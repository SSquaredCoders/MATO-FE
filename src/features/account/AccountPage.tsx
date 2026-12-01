import React, { useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { loginUser, logoutUser, registerUser } from "../../shared/api/auth";
import { useAuthStore } from "../../shared/auth/useAuthStore";
import { useAppNoticeStore } from "../../shared/store/useAppNoticeStore";
import { useSessionStore } from "../../shared/store/useSessionStore";

type AccountMode = "login" | "register";

function withErrorDetail(message: string, error: unknown) {
  return error instanceof Error && error.message ? `${message} ${error.message}` : message;
}

export default function AccountPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const authReady = useAuthStore((state) => state.ready);
  const user = useAuthStore((state) => state.user);
  const setSession = useAuthStore((state) => state.setSession);
  const clearSession = useAuthStore((state) => state.clearSession);
  const setCurrentNickname = useSessionStore((state) => state.setCurrentNickname);
  const defaultMode = useMemo<AccountMode>(() => {
    return location.pathname === "/signup" ? "register" : "login";
  }, [location.pathname]);

  const [mode, setMode] = useState<AccountMode>(defaultMode);
  const [userId, setUserId] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [nickname, setNickname] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const noticeMessage = useAppNoticeStore((state) => state.notice?.message);
  // Ban rejections already appear in the app-wide notice; avoid announcing the same text twice.
  const visibleError = error && error !== noticeMessage ? error : null;

  const resetFeedback = () => {
    setMessage(null);
    setError(null);
  };

  const handleLogin = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    resetFeedback();
    setPending(true);

    try {
      const session = await loginUser({
        userId: userId.trim(),
        password,
      });
      setSession(session.user, session.accessToken);
      setMessage(`${session.user.nickname} 계정으로 로그인했습니다.`);
      navigate("/maps");
    } catch (loginError) {
      setError((loginError as Error).message || "로그인에 실패했습니다.");
    } finally {
      setPending(false);
    }
  };

  const handleRegister = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    resetFeedback();
    setPending(true);
    const credentials = { userId: userId.trim(), password };

    try {
      try {
        await registerUser({
          ...credentials,
          confirmPassword,
          nickname: nickname.trim(),
        });
      } catch (registerError) {
        setError(withErrorDetail("회원가입 요청에 실패했습니다.", registerError));
        return;
      }

      let session;
      try {
        session = await loginUser(credentials);
      } catch (loginError) {
        setUserId(credentials.userId);
        setPassword("");
        setConfirmPassword("");
        setMode("login");
        setError(withErrorDetail(
          "계정은 생성됐지만 자동 로그인에 실패했습니다. 다시 가입하지 말고 로그인해 주세요.",
          loginError,
        ));
        return;
      }

      setSession(session.user, session.accessToken);
      setMessage(`${session.user.nickname} 계정을 만들고 바로 로그인했습니다.`);
      navigate("/maps");
    } finally {
      setPending(false);
    }
  };

  const handleLogout = async () => {
    resetFeedback();
    setPending(true);

    try {
      await logoutUser();
      setMessage("로그아웃했습니다.");
    } catch (logoutError) {
      setError((logoutError as Error).message || "로그아웃 요청에 실패했습니다.");
    } finally {
      setCurrentNickname("");
      clearSession();
      setPending(false);
    }
  };

  if (!authReady) {
    return (
      <section className="panel stack account-page">
        <p className="eyebrow">계정</p>
        <h2>로그인 상태를 확인하고 있습니다.</h2>
        <p className="footnote">잠시만 기다리면 바로 이어서 사용할 수 있습니다.</p>
      </section>
    );
  }

  if (user) {
    return (
      <section className="panel stack account-page">
        <div className="panel__header">
          <div>
            <p className="eyebrow">내 계정</p>
            <h2>{user.nickname} 계정으로 로그인되어 있습니다.</h2>
          </div>
          <div className="chip-list">
            <span className="chip">아이디 {user.userId}</span>
            <span className="chip">{user.role}</span>
          </div>
        </div>

        <p className="lede">
          로그인한 계정은 맵 작성자와 자동으로 연결됩니다. 맵 관리와 방 입장에 필요한 닉네임도
          현재 계정을 기준으로 채워집니다.
        </p>

        <div className="account-page__sections">
          <article className="account-page__card">
            <p className="eyebrow">바로 가기</p>
            <h3>지금 바로 이어서 작업할 수 있습니다.</h3>
            <div className="button-row">
              <Link className="button" to="/maps">
                맵으로 이동
              </Link>
              <Link className="button button--ghost" to="/">
                로비로 이동
              </Link>
            </div>
          </article>

          <article className="account-page__card">
            <p className="eyebrow">세션</p>
            <h3>현재 브라우저 로그인 상태</h3>
            <div className="button-row">
              <button className="button button--ghost" onClick={handleLogout} type="button">
                {pending ? "정리 중..." : "로그아웃"}
              </button>
            </div>
          </article>
        </div>

        {message ? <p className="footnote account-page__message">{message}</p> : null}
        {visibleError ? <p role="alert" className="app-error account-page__error">{visibleError}</p> : null}
      </section>
    );
  }

  return (
    <section className="panel stack account-page">
      <div className="panel__header">
        <div>
          <p className="eyebrow">계정</p>
          <h2>로그인하면 맵 작성과 관리가 계정 기준으로 자동 연결됩니다.</h2>
        </div>
        <div className="chip-list">
          <span className="chip">맵 작성자 자동 연결</span>
          <span className="chip">방 입장 닉네임 자동 반영</span>
        </div>
      </div>

      <p className="lede">
        로그인 후 맵을 만들면 작성자 정보가 자동으로 저장됩니다. 비로그인 상태에서는 로비에서
        닉네임을 직접 입력해 방에만 참가할 수 있습니다.
      </p>

      <div className="button-row">
        <button
          className={`button button--ghost${mode === "login" ? " map-mode-button--active" : ""}`}
          disabled={pending}
          onClick={() => {
            setMode("login");
            resetFeedback();
          }}
          type="button"
        >
          로그인
        </button>
        <button
          className={`button button--ghost${mode === "register" ? " map-mode-button--active" : ""}`}
          disabled={pending}
          onClick={() => {
            setMode("register");
            resetFeedback();
          }}
          type="button"
        >
          회원가입
        </button>
      </div>

      {mode === "login" ? (
        <form className="stack" onSubmit={handleLogin}>
          <label className="field">
            <span>아이디</span>
            <input
              autoComplete="username"
              value={userId}
              onChange={(event) => setUserId(event.target.value)}
              placeholder="로그인 아이디"
              required
            />
          </label>

          <label className="field">
            <span>비밀번호</span>
            <input
              autoComplete="current-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="비밀번호"
              required
            />
          </label>

          <div className="button-row">
            <button className="button" disabled={pending} type="submit">
              {pending ? "로그인 중..." : "로그인"}
            </button>
          </div>
        </form>
      ) : (
        <form className="stack" onSubmit={handleRegister}>
          <label className="field">
            <span>아이디</span>
            <input
              autoComplete="username"
              value={userId}
              onChange={(event) => setUserId(event.target.value)}
              placeholder="새 아이디"
              required
            />
          </label>

          <label className="field">
            <span>닉네임</span>
            <input
              autoComplete="nickname"
              value={nickname}
              onChange={(event) => setNickname(event.target.value)}
              placeholder="게임에서 표시될 이름"
              required
            />
          </label>

          <label className="field">
            <span>비밀번호</span>
            <input
              autoComplete="new-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="비밀번호"
              required
            />
          </label>

          <label className="field">
            <span>비밀번호 확인</span>
            <input
              autoComplete="new-password"
              type="password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              placeholder="비밀번호 다시 입력"
              required
            />
          </label>

          <div className="button-row">
            <button className="button" disabled={pending} type="submit">
              {pending ? "계정 만드는 중..." : "회원가입 후 바로 로그인"}
            </button>
          </div>
        </form>
      )}

      {message ? <p className="footnote account-page__message">{message}</p> : null}
      {visibleError ? <p role="alert" className="app-error account-page__error">{visibleError}</p> : null}
    </section>
  );
}
