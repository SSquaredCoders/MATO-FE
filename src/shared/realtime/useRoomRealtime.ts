import { Client, type IFrame } from "@stomp/stompjs";
import { useEffect, useRef } from "react";
import { resolveErrorMessage } from "../api/http";
import { handleAccessRejection, isAccessRejectionCode } from "../auth/accessRejection";
import { useAuthStore } from "../auth/useAuthStore";
import { WS_BASE_URL } from "../config/env";
import type {
  ClientEnvelope,
  ClientEventType,
  ConnectionState,
  RoomEventPayload,
  ServerEnvelope,
} from "../types/contracts";

export interface RealtimeRejection {
  code: string | null;
  message: string;
}

interface UseRoomRealtimeOptions {
  roomName: string;
  onEnvelope: (envelope: ServerEnvelope<RoomEventPayload>) => void;
  onConnectionChange: (state: ConnectionState) => void;
  onRejected?: (rejection: RealtimeRejection) => void;
}

interface RoomRealtimeHandle {
  publishEvent: (type: ClientEventType, payload: unknown) => void;
}

const knownStompErrorCodes = /\b(USER_BANNED|IP_BANNED|UNAUTHORIZED)\b/u;

export function parseStompRejection(frame: Pick<IFrame, "headers" | "body">): RealtimeRejection {
  const headerMessage = frame.headers?.message ?? "";
  let code: string | null = null;
  let rawMessage: unknown = null;
  try {
    const data = JSON.parse(frame.body || "null") as { errorCode?: unknown; message?: unknown } | null;
    if (data && typeof data === "object") {
      code = typeof data.errorCode === "string" ? data.errorCode : null;
      rawMessage = data.message;
    }
  } catch {
    rawMessage = frame.body;
  }
  code ??= `${headerMessage}\n${frame.body ?? ""}`.match(knownStompErrorCodes)?.[1] ?? null;
  return {
    code,
    message: resolveErrorMessage(403, code ?? undefined, rawMessage),
  };
}

export function useRoomRealtime({
  roomName,
  onEnvelope,
  onConnectionChange,
  onRejected,
}: UseRoomRealtimeOptions): RoomRealtimeHandle {
  const clientRef = useRef<Client | null>(null);
  const roomNameRef = useRef(roomName);
  const onEnvelopeRef = useRef(onEnvelope);
  const onConnectionChangeRef = useRef(onConnectionChange);
  const onRejectedRef = useRef(onRejected);
  const publishEventRef = useRef<RoomRealtimeHandle["publishEvent"]>(
    (type, payload) => {
      const client = clientRef.current;
      if (!client?.connected) {
        return;
      }

      const envelope: ClientEnvelope = {
        type,
        roomName: roomNameRef.current,
        payload,
        clientTimestamp: new Date().toISOString(),
      };

      client.publish({
        destination: "/app/v2/game.send",
        body: JSON.stringify(envelope),
      });
    },
  );

  useEffect(() => {
    roomNameRef.current = roomName;
  }, [roomName]);

  useEffect(() => {
    onEnvelopeRef.current = onEnvelope;
  }, [onEnvelope]);

  useEffect(() => {
    onConnectionChangeRef.current = onConnectionChange;
  }, [onConnectionChange]);

  useEffect(() => {
    onRejectedRef.current = onRejected;
  }, [onRejected]);

  useEffect(() => {
    let disposed = false;
    let blocked = false;
    const client = new Client({
      brokerURL: WS_BASE_URL,
      reconnectDelay: 3000,
      debug: () => {},
      beforeConnect: () => {
        const token = useAuthStore.getState().accessToken;
        client.connectHeaders = token ? { Authorization: `Bearer ${token}` } : {};
      },
      onConnect: () => {
        client.subscribe(`/topic/v2/rooms/${roomName}`, (frame) => {
          const envelope = JSON.parse(
            frame.body,
          ) as ServerEnvelope<RoomEventPayload>;
          onEnvelopeRef.current(envelope);
        });
        onConnectionChangeRef.current("connected");
      },
      onStompError: (frame) => {
        const rejection = parseStompRejection(frame);
        if (isAccessRejectionCode(rejection.code)) {
          // Bans are not transient, so reconnecting would only repeat the rejection.
          blocked = true;
          void client.deactivate();
          handleAccessRejection(rejection.code, rejection.message);
        } else if (rejection.code === "UNAUTHORIZED") {
          // The stored token no longer maps to a user; the next reconnect joins as a guest.
          useAuthStore.getState().clearSession();
        }
        if (rejection.code) {
          onRejectedRef.current?.(rejection);
        }
        onConnectionChangeRef.current("error");
      },
      onWebSocketClose: () => {
        if (!disposed) {
          onConnectionChangeRef.current(blocked ? "error" : "reconnecting");
        }
      },
    });

    clientRef.current = client;
    onConnectionChangeRef.current("connecting");
    client.activate();

    return () => {
      disposed = true;
      clientRef.current = null;
      onConnectionChangeRef.current("idle");
      void client.deactivate();
    };
  }, [roomName]);

  return {
    publishEvent: publishEventRef.current,
  };
}
