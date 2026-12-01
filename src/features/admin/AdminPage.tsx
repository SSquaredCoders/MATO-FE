import React, { useEffect, useId, useRef, useState } from "react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import "./admin.css";
import {
  banAdminUser,
  closeAdminRoom,
  createAdminIpBan,
  deleteAdminIpBan,
  deleteAdminMap,
  fetchAdminIpBans,
  fetchAdminMaps,
  fetchAdminRooms,
  fetchAdminUsers,
  unbanAdminUser,
} from "../../shared/api/admin";
import { isAdminRole, isAdminUser } from "../../shared/auth/permissions";
import { useAuthStore } from "../../shared/auth/useAuthStore";
import type {
  AdminIpBan,
  AdminMap,
  AdminMapVersion,
  AdminPage as AdminPageData,
  AdminUser,
  GamePhase,
  RoomSummary,
} from "../../shared/types/contracts";

const PAGE_SIZE = 20;

function replacePageItem<T extends { id: number }>(data: AdminPageData<T> | undefined, next: T) {
  return data ? { ...data, items: data.items.map((item) => (item.id === next.id ? next : item)) } : data;
}

function removePageItems<T>(data: AdminPageData<T> | undefined, matches: (item: T) => boolean) {
  if (!data) {
    return data;
  }
  const items = data.items.filter((item) => !matches(item));
  const removed = data.items.length - items.length;
  return removed === 0 ? data : { ...data, items, totalElements: Math.max(0, data.totalElements - removed) };
}

type AdminTab = "users" | "ips" | "maps" | "rooms";

const tabs: Array<{ id: AdminTab; label: string }> = [
  { id: "users", label: "회원" },
  { id: "ips", label: "IP 차단" },
  { id: "maps", label: "맵" },
  { id: "rooms", label: "방" },
];

const phaseLabels: Record<GamePhase, string> = {
  LOBBY: "대기",
  COUNTDOWN: "카운트다운",
  PLAYING: "플레이 중",
  SCORING: "정산 중",
  FINISHED: "종료",
};

const visibilityLabels: Record<string, string> = {
  public: "공개",
  private: "비공개",
  PUBLIC: "공개",
  PRIVATE: "비공개",
};

function isAdminTab(value: string | null): value is AdminTab {
  return tabs.some((tab) => tab.id === value);
}

function formatDateTime(value: string | null | undefined) {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" });
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export default function AdminPage() {
  const ready = useAuthStore((state) => state.ready);
  const user = useAuthStore((state) => state.user);

  if (!ready) {
    return (
      <section className="admin-page admin-page--gate" aria-busy="true">
        <p className="admin-page__eyebrow">관리자</p>
        <h2>권한을 확인하는 중입니다.</h2>
      </section>
    );
  }

  if (!user) {
    return (
      <section className="admin-page admin-page--gate">
        <p className="admin-page__eyebrow">관리자</p>
        <h2>관리자 로그인이 필요합니다.</h2>
        <p>관리자 계정으로 로그인한 뒤 다시 열어 주세요.</p>
        <Link className="admin-button admin-button--primary" to="/login">로그인하기</Link>
      </section>
    );
  }

  if (!isAdminUser(user)) {
    return (
      <section className="admin-page admin-page--gate">
        <p className="admin-page__eyebrow">관리자</p>
        <h2>관리자 권한이 없습니다.</h2>
        <p>이 화면은 관리자 계정에서만 사용할 수 있습니다.</p>
        <Link className="admin-button" to="/">게임 로비로 돌아가기</Link>
      </section>
    );
  }

  return <AdminConsole />;
}

function AdminConsole() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const activeTab: AdminTab = isAdminTab(tabParam) ? tabParam : "users";
  const [ipPrefill, setIpPrefill] = useState<{ ip: string; reason: string } | null>(null);

  const selectTab = (tab: AdminTab) => {
    setSearchParams(tab === "users" ? {} : { tab }, { replace: true });
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!offset) {
      return;
    }
    event.preventDefault();
    const next = tabs[(index + offset + tabs.length) % tabs.length];
    selectTab(next.id);
    document.getElementById(`admin-tab-${next.id}`)?.focus();
  };

  return (
    <section className="admin-page" aria-labelledby="admin-title">
      <header className="admin-page__header">
        <div>
          <p className="admin-page__eyebrow">관리자</p>
          <h2 id="admin-title">운영 관리</h2>
        </div>
        <p>회원과 접속 IP를 차단하고, 맵과 방을 정리합니다. 모든 작업은 서버 권한 확인을 거칩니다.</p>
      </header>

      <div className="admin-tabs" role="tablist" aria-label="관리 항목">
        {tabs.map((tab, index) => (
          <button
            key={tab.id}
            id={`admin-tab-${tab.id}`}
            className={tab.id === activeTab ? "admin-tab admin-tab--active" : "admin-tab"}
            type="button"
            role="tab"
            aria-selected={tab.id === activeTab}
            aria-controls={`admin-panel-${tab.id}`}
            tabIndex={tab.id === activeTab ? 0 : -1}
            onClick={() => selectTab(tab.id)}
            onKeyDown={(event) => handleTabKeyDown(event, index)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div
        className="admin-panel"
        id={`admin-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`admin-tab-${activeTab}`}
      >
        {activeTab === "users" && (
          <UsersSection
            onBanIp={(ip, reason) => {
              setIpPrefill({ ip, reason });
              selectTab("ips");
            }}
          />
        )}
        {activeTab === "ips" && (
          <IpBansSection prefill={ipPrefill} onPrefillUsed={() => setIpPrefill(null)} />
        )}
        {activeTab === "maps" && <MapsSection />}
        {activeTab === "rooms" && <RoomsSection />}
      </div>
    </section>
  );
}

interface FeedbackState {
  tone: "success" | "error";
  text: string;
}

function Feedback({ feedback }: { feedback: FeedbackState | null }) {
  if (!feedback) {
    return null;
  }
  return (
    <p
      className={`admin-feedback admin-feedback--${feedback.tone}`}
      role={feedback.tone === "error" ? "alert" : "status"}
    >
      {feedback.text}
    </p>
  );
}

function Pagination({
  data,
  page,
  onPageChange,
  label,
}: {
  data: AdminPageData<unknown> | undefined;
  page: number;
  onPageChange: (page: number) => void;
  label: string;
}) {
  const totalPages = Math.max(data?.totalPages ?? 1, 1);
  return (
    <nav className="admin-pagination" aria-label={`${label} 페이지`}>
      <button
        className="admin-button"
        type="button"
        disabled={page <= 0}
        onClick={() => onPageChange(page - 1)}
      >
        이전
      </button>
      <span>
        {Math.min(page + 1, totalPages)} / {totalPages} 페이지 · 총 {(data?.totalElements ?? 0).toLocaleString("ko-KR")}건
      </span>
      <button
        className="admin-button"
        type="button"
        disabled={page + 1 >= totalPages}
        onClick={() => onPageChange(page + 1)}
      >
        다음
      </button>
    </nav>
  );
}

function ListState({
  isLoading,
  error,
  isEmpty,
  emptyText,
}: {
  isLoading: boolean;
  error: unknown;
  isEmpty: boolean;
  emptyText: string;
}) {
  if (isLoading) {
    return <p className="admin-empty" aria-busy="true">불러오는 중입니다.</p>;
  }
  if (error) {
    return <p className="admin-feedback admin-feedback--error" role="alert">{errorMessage(error, "목록을 불러오지 못했습니다.")}</p>;
  }
  if (isEmpty) {
    return <p className="admin-empty">{emptyText}</p>;
  }
  return null;
}

interface ConfirmDialogProps {
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  children?: React.ReactNode;
}

function ConfirmDialog({
  title,
  description,
  confirmLabel,
  danger,
  pending,
  error,
  onConfirm,
  onCancel,
  children,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const firstField = dialogRef.current?.querySelector<HTMLElement>("input, textarea, button");
    firstField?.focus();
    return () => previous?.focus?.();
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !pending) {
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key !== "Tab") {
      return;
    }
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
      "input:not([disabled]), textarea:not([disabled]), button:not([disabled])",
    );
    if (!focusable?.length) {
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="admin-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="admin-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onKeyDown={handleKeyDown}
      >
        <h3 id={titleId}>{title}</h3>
        <div id={descriptionId} className="admin-dialog__description">{description}</div>
        {children}
        {error && <p className="admin-feedback admin-feedback--error" role="alert">{error}</p>}
        <div className="admin-dialog__actions">
          <button className="admin-button" type="button" onClick={onCancel} disabled={pending}>
            취소
          </button>
          <button
            className={danger ? "admin-button admin-button--danger" : "admin-button admin-button--primary"}
            type="button"
            onClick={onConfirm}
            disabled={pending}
          >
            {pending ? "처리 중" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

type UserAction = { kind: "ban" | "unban"; user: AdminUser };

function UsersSection({ onBanIp }: { onBanIp: (ip: string, reason: string) => void }) {
  const queryClient = useQueryClient();
  const currentUserId = useAuthStore((state) => state.user?.id);
  const [draftQuery, setDraftQuery] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [action, setAction] = useState<UserAction | null>(null);
  const [reason, setReason] = useState("");
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const usersQuery = useQuery({
    queryKey: ["admin", "users", query, page],
    queryFn: () => fetchAdminUsers({ q: query, page, size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });

  const mutation = useMutation({
    mutationFn: ({ kind, user }: UserAction) =>
      kind === "ban"
        ? banAdminUser(user.id, reason.trim() ? { reason: reason.trim() } : {})
        : unbanAdminUser(user.id),
    onSuccess: (updated, { kind }) => {
      setFeedback({
        tone: "success",
        text: kind === "ban"
          ? `${updated.nickname}(${updated.userId}) 회원을 차단했습니다.`
          : `${updated.nickname}(${updated.userId}) 회원의 차단을 해제했습니다.`,
      });
      setAction(null);
      setReason("");
      queryClient.setQueriesData<AdminPageData<AdminUser>>(
        { queryKey: ["admin", "users"] },
        (data) => replacePageItem(data, updated),
      );
      void queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    },
  });

  const openAction = (next: UserAction) => {
    mutation.reset();
    setReason("");
    setAction(next);
  };

  const users = usersQuery.data?.items ?? [];

  return (
    <div className="admin-section">
      <form
        className="admin-toolbar"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(draftQuery.trim());
          setPage(0);
        }}
      >
        <label className="admin-field admin-field--grow">
          <span>회원 검색</span>
          <input
            type="search"
            value={draftQuery}
            placeholder="아이디, 닉네임 또는 IP"
            onChange={(event) => setDraftQuery(event.target.value)}
          />
        </label>
        <button className="admin-button admin-button--primary" type="submit">검색</button>
      </form>

      <Feedback feedback={feedback} />
      <ListState
        isLoading={usersQuery.isLoading}
        error={usersQuery.error}
        isEmpty={!usersQuery.isLoading && !usersQuery.error && users.length === 0}
        emptyText={query ? "검색 결과가 없습니다." : "가입한 회원이 없습니다."}
      />

      {users.length > 0 && (
        <table className="admin-table">
          <caption className="sr-only">회원 목록</caption>
          <thead>
            <tr>
              <th scope="col">회원</th>
              <th scope="col">상태</th>
              <th scope="col">IP</th>
              <th scope="col">가입일</th>
              <th scope="col"><span className="sr-only">작업</span></th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => {
              const protectedUser = isAdminRole(user.role) || user.id === currentUserId;
              const knownIp = user.lastLoginIp || user.signupIp;
              return (
                <tr key={user.id}>
                  <td data-label="회원">
                    <strong>{user.nickname}</strong>
                    <span className="admin-muted">{user.userId}</span>
                    {isAdminRole(user.role) && <span className="admin-badge">관리자</span>}
                  </td>
                  <td data-label="상태">
                    {user.banned ? (
                      <>
                        <span className="admin-badge admin-badge--danger">차단됨</span>
                        <span className="admin-muted">{formatDateTime(user.bannedAt)}</span>
                        {user.banReason && <span className="admin-muted">사유: {user.banReason}</span>}
                      </>
                    ) : (
                      <span className="admin-badge admin-badge--ok">정상</span>
                    )}
                  </td>
                  <td data-label="IP">
                    <span className="admin-ip">가입 {user.signupIp ?? "-"}</span>
                    <span className="admin-ip">최근 {user.lastLoginIp ?? "-"}</span>
                    <span className="admin-muted">최근 로그인 {formatDateTime(user.lastLoginAt)}</span>
                  </td>
                  <td data-label="가입일">{formatDateTime(user.createdAt)}</td>
                  <td data-label="작업" className="admin-table__action-cell">
                    <div className="admin-table__actions">
                    {protectedUser ? (
                      <span className="admin-muted">차단 불가</span>
                    ) : user.banned ? (
                      <button className="admin-button" type="button" onClick={() => openAction({ kind: "unban", user })}>
                        차단 해제
                      </button>
                    ) : (
                      <button className="admin-button admin-button--danger" type="button" onClick={() => openAction({ kind: "ban", user })}>
                        회원 차단
                      </button>
                    )}
                    {!protectedUser && knownIp && (
                      <button
                        className="admin-button"
                        type="button"
                        onClick={() => onBanIp(knownIp, `${user.userId} 회원 관련 차단`)}
                      >
                        IP 차단
                      </button>
                    )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <Pagination data={usersQuery.data} page={page} onPageChange={setPage} label="회원" />

      {action && (
        <ConfirmDialog
          title={action.kind === "ban" ? "회원을 차단할까요?" : "회원 차단을 해제할까요?"}
          description={
            action.kind === "ban"
              ? <p><strong>{action.user.nickname}</strong>({action.user.userId}) 회원은 로그인과 게임 접속이 막힙니다.</p>
              : <p><strong>{action.user.nickname}</strong>({action.user.userId}) 회원이 다시 로그인할 수 있게 됩니다.</p>
          }
          confirmLabel={action.kind === "ban" ? "차단하기" : "해제하기"}
          danger={action.kind === "ban"}
          pending={mutation.isPending}
          error={mutation.error ? errorMessage(mutation.error, "요청을 처리하지 못했습니다.") : null}
          onCancel={() => setAction(null)}
          onConfirm={() => mutation.mutate(action)}
        >
          {action.kind === "ban" && (
            <label className="admin-field">
              <span>차단 사유 (선택)</span>
              <textarea
                rows={3}
                maxLength={200}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}

function IpBansSection({
  prefill,
  onPrefillUsed,
}: {
  prefill: { ip: string; reason: string } | null;
  onPrefillUsed: () => void;
}) {
  const queryClient = useQueryClient();
  const [ip, setIp] = useState(prefill?.ip ?? "");
  const [reason, setReason] = useState(prefill?.reason ?? "");
  const [page, setPage] = useState(0);
  const [removing, setRemoving] = useState<AdminIpBan | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const ipInputRef = useRef<HTMLInputElement | null>(null);
  const hasPrefill = prefill !== null;

  useEffect(() => {
    if (hasPrefill) {
      ipInputRef.current?.focus();
      onPrefillUsed();
    }
  }, [hasPrefill, onPrefillUsed]);

  const bansQuery = useQuery({
    queryKey: ["admin", "ip-bans", page],
    queryFn: () => fetchAdminIpBans({ page, size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });

  const createMutation = useMutation({
    mutationFn: () => createAdminIpBan(reason.trim() ? { ip: ip.trim(), reason: reason.trim() } : { ip: ip.trim() }),
    onSuccess: (created) => {
      setFeedback({ tone: "success", text: `${created.ip} 접속을 차단했습니다.` });
      setIp("");
      setReason("");
      void queryClient.invalidateQueries({ queryKey: ["admin", "ip-bans"] });
    },
    onError: (error) => {
      setFeedback({ tone: "error", text: errorMessage(error, "IP를 차단하지 못했습니다.") });
    },
  });

  const removeMutation = useMutation({
    mutationFn: (ban: AdminIpBan) => deleteAdminIpBan(ban.id),
    onSuccess: (_, ban) => {
      setFeedback({ tone: "success", text: `${ban.ip} 차단을 해제했습니다.` });
      setRemoving(null);
      queryClient.setQueriesData<AdminPageData<AdminIpBan>>(
        { queryKey: ["admin", "ip-bans"] },
        (data) => removePageItems(data, (item) => item.id === ban.id),
      );
      void queryClient.invalidateQueries({ queryKey: ["admin", "ip-bans"] });
    },
  });

  const bans = bansQuery.data?.items ?? [];

  return (
    <div className="admin-section">
      <form
        className="admin-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ip.trim()) {
            setFeedback({ tone: "error", text: "차단할 IP 주소를 입력해 주세요." });
            ipInputRef.current?.focus();
            return;
          }
          setFeedback(null);
          createMutation.mutate();
        }}
      >
        <label className="admin-field">
          <span>IP 주소</span>
          <input
            ref={ipInputRef}
            value={ip}
            autoComplete="off"
            spellCheck={false}
            placeholder="예: 203.0.113.10"
            maxLength={64}
            onChange={(event) => setIp(event.target.value)}
          />
        </label>
        <label className="admin-field admin-field--grow">
          <span>사유 (선택)</span>
          <input
            value={reason}
            maxLength={200}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        <button className="admin-button admin-button--danger" type="submit" disabled={createMutation.isPending}>
          {createMutation.isPending ? "처리 중" : "IP 차단"}
        </button>
      </form>

      <Feedback feedback={feedback} />
      <ListState
        isLoading={bansQuery.isLoading}
        error={bansQuery.error}
        isEmpty={!bansQuery.isLoading && !bansQuery.error && bans.length === 0}
        emptyText="차단된 IP가 없습니다."
      />

      {bans.length > 0 && (
        <table className="admin-table">
          <caption className="sr-only">차단된 IP 목록</caption>
          <thead>
            <tr>
              <th scope="col">IP</th>
              <th scope="col">사유</th>
              <th scope="col">등록</th>
              <th scope="col"><span className="sr-only">작업</span></th>
            </tr>
          </thead>
          <tbody>
            {bans.map((ban) => (
              <tr key={ban.id}>
                <td data-label="IP"><strong className="admin-ip">{ban.ip}</strong></td>
                <td data-label="사유">{ban.reason || <span className="admin-muted">-</span>}</td>
                <td data-label="등록">
                  <span>{ban.createdBy ?? "-"}</span>
                  <span className="admin-muted">{formatDateTime(ban.createdAt)}</span>
                </td>
                <td data-label="작업" className="admin-table__action-cell">
                  <div className="admin-table__actions">
                  <button
                    className="admin-button"
                    type="button"
                    onClick={() => {
                      removeMutation.reset();
                      setRemoving(ban);
                    }}
                  >
                    차단 해제
                  </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <Pagination data={bansQuery.data} page={page} onPageChange={setPage} label="IP 차단" />

      {removing && (
        <ConfirmDialog
          title="IP 차단을 해제할까요?"
          description={<p><strong className="admin-ip">{removing.ip}</strong>에서 다시 접속할 수 있게 됩니다.</p>}
          confirmLabel="해제하기"
          pending={removeMutation.isPending}
          error={removeMutation.error ? errorMessage(removeMutation.error, "차단을 해제하지 못했습니다.") : null}
          onCancel={() => setRemoving(null)}
          onConfirm={() => removeMutation.mutate(removing)}
        />
      )}
    </div>
  );
}

function MapsSection() {
  const queryClient = useQueryClient();
  const [version, setVersion] = useState<AdminMapVersion>("v2");
  const [draftQuery, setDraftQuery] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [deleting, setDeleting] = useState<AdminMap | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const mapsQuery = useQuery({
    queryKey: ["admin", "maps", version, query, page],
    queryFn: () => fetchAdminMaps({ version, q: query, page, size: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });

  const deleteMutation = useMutation({
    mutationFn: (map: AdminMap) => deleteAdminMap(map.id, map.version ?? version),
    onSuccess: (_, map) => {
      setFeedback({ tone: "success", text: `"${map.name}" 맵을 삭제했습니다.` });
      setDeleting(null);
      queryClient.setQueriesData<AdminPageData<AdminMap>>(
        { queryKey: ["admin", "maps", map.version ?? version] },
        (data) => removePageItems(data, (item) => item.id === map.id),
      );
      void queryClient.invalidateQueries({ queryKey: ["admin", "maps"] });
      void queryClient.invalidateQueries({ queryKey: ["maps"] });
    },
  });

  const maps = mapsQuery.data?.items ?? [];

  return (
    <div className="admin-section">
      <form
        className="admin-toolbar"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(draftQuery.trim());
          setPage(0);
        }}
      >
        <div className="admin-segment" role="group" aria-label="맵 종류">
          {(["v2", "legacy"] as const).map((option) => (
            <button
              key={option}
              className={option === version ? "admin-button admin-button--selected" : "admin-button"}
              type="button"
              aria-pressed={option === version}
              onClick={() => {
                setVersion(option);
                setPage(0);
              }}
            >
              {option === "v2" ? "현재 맵" : "이전 버전 맵"}
            </button>
          ))}
        </div>
        <label className="admin-field admin-field--grow">
          <span>맵 검색</span>
          <input
            type="search"
            value={draftQuery}
            placeholder="맵 이름 또는 제작자"
            onChange={(event) => setDraftQuery(event.target.value)}
          />
        </label>
        <button className="admin-button admin-button--primary" type="submit">검색</button>
      </form>

      <Feedback feedback={feedback} />
      <ListState
        isLoading={mapsQuery.isLoading}
        error={mapsQuery.error}
        isEmpty={!mapsQuery.isLoading && !mapsQuery.error && maps.length === 0}
        emptyText={query ? "검색 결과가 없습니다." : "등록된 맵이 없습니다."}
      />

      {maps.length > 0 && (
        <table className="admin-table">
          <caption className="sr-only">맵 목록</caption>
          <thead>
            <tr>
              <th scope="col">맵</th>
              <th scope="col">제작자</th>
              <th scope="col">공개</th>
              <th scope="col">생성일</th>
              <th scope="col"><span className="sr-only">작업</span></th>
            </tr>
          </thead>
          <tbody>
            {maps.map((map) => (
              <tr key={`${map.version}-${map.id}`}>
                <td data-label="맵">
                  <strong>{map.name}</strong>
                  <span className="admin-muted">#{map.id}</span>
                </td>
                <td data-label="제작자">{map.createdBy ?? "-"}</td>
                <td data-label="공개">{map.visibility ? visibilityLabels[map.visibility] ?? map.visibility : "-"}</td>
                <td data-label="생성일">{formatDateTime(map.createdAt)}</td>
                <td data-label="작업" className="admin-table__action-cell">
                  <div className="admin-table__actions">
                  <button
                    className="admin-button admin-button--danger"
                    type="button"
                    onClick={() => {
                      deleteMutation.reset();
                      setDeleting(map);
                    }}
                  >
                    삭제
                  </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <Pagination data={mapsQuery.data} page={page} onPageChange={setPage} label="맵" />

      {deleting && (
        <ConfirmDialog
          title="맵을 삭제할까요?"
          description={<p><strong>{deleting.name}</strong> 맵과 곡 구성이 삭제되며 되돌릴 수 없습니다.</p>}
          confirmLabel="삭제하기"
          danger
          pending={deleteMutation.isPending}
          error={deleteMutation.error ? errorMessage(deleteMutation.error, "맵을 삭제하지 못했습니다.") : null}
          onCancel={() => setDeleting(null)}
          onConfirm={() => deleteMutation.mutate(deleting)}
        />
      )}
    </div>
  );
}

function RoomsSection() {
  const queryClient = useQueryClient();
  const [closing, setClosing] = useState<RoomSummary | null>(null);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);

  const roomsQuery = useQuery({
    queryKey: ["admin", "rooms"],
    queryFn: fetchAdminRooms,
    staleTime: 0,
    refetchInterval: 15_000,
  });

  const closeMutation = useMutation({
    mutationFn: (room: RoomSummary) => closeAdminRoom(room.name),
    onSuccess: (_, room) => {
      setFeedback({ tone: "success", text: `"${room.name}" 방을 종료했습니다.` });
      setClosing(null);
      queryClient.setQueryData<RoomSummary[]>(
        ["admin", "rooms"],
        (rooms) => rooms?.filter((item) => item.name !== room.name),
      );
      void queryClient.invalidateQueries({ queryKey: ["admin", "rooms"] });
      void queryClient.invalidateQueries({ queryKey: ["lobby-rooms"] });
    },
  });

  const rooms = roomsQuery.data ?? [];

  return (
    <div className="admin-section">
      <div className="admin-toolbar admin-toolbar--end">
        <p className="admin-muted">현재 열린 방 {rooms.length.toLocaleString("ko-KR")}개</p>
        <button
          className="admin-button"
          type="button"
          disabled={roomsQuery.isFetching}
          onClick={() => void roomsQuery.refetch()}
        >
          {roomsQuery.isFetching ? "새로고침 중" : "새로고침"}
        </button>
      </div>

      <Feedback feedback={feedback} />
      <ListState
        isLoading={roomsQuery.isLoading}
        error={roomsQuery.error}
        isEmpty={!roomsQuery.isLoading && !roomsQuery.error && rooms.length === 0}
        emptyText="열린 방이 없습니다."
      />

      {rooms.length > 0 && (
        <table className="admin-table">
          <caption className="sr-only">방 목록</caption>
          <thead>
            <tr>
              <th scope="col">방</th>
              <th scope="col">방장</th>
              <th scope="col">인원</th>
              <th scope="col">상태</th>
              <th scope="col">맵</th>
              <th scope="col"><span className="sr-only">작업</span></th>
            </tr>
          </thead>
          <tbody>
            {rooms.map((room) => (
              <tr key={room.name}>
                <td data-label="방"><strong>{room.name}</strong></td>
                <td data-label="방장">{room.hostNickname || "-"}</td>
                <td data-label="인원">{room.participantCount} / {room.maxParticipants}</td>
                <td data-label="상태">{phaseLabels[room.phase] ?? room.phase}</td>
                <td data-label="맵">{room.map?.name ?? <span className="admin-muted">선택 전</span>}</td>
                <td data-label="작업" className="admin-table__action-cell">
                  <div className="admin-table__actions">
                  <button
                    className="admin-button admin-button--danger"
                    type="button"
                    onClick={() => {
                      closeMutation.reset();
                      setClosing(room);
                    }}
                  >
                    강제 종료
                  </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {closing && (
        <ConfirmDialog
          title="방을 강제로 종료할까요?"
          description={
            <p>
              <strong>{closing.name}</strong> 방의 참가자 {closing.participantCount}명이 로비로 이동하고 진행 중인 게임은 저장되지 않습니다.
            </p>
          }
          confirmLabel="종료하기"
          danger
          pending={closeMutation.isPending}
          error={closeMutation.error ? errorMessage(closeMutation.error, "방을 종료하지 못했습니다.") : null}
          onCancel={() => setClosing(null)}
          onConfirm={() => closeMutation.mutate(closing)}
        />
      )}
    </div>
  );
}
