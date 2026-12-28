import {
  StrictMode,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import {
  ApiError,
  approveCaregiverLink,
  clearSession,
  createCaregiverInvite,
  createMedicine,
  createSchedule,
  deleteMedicine,
  createTelegramLinkCode,
  getCaregiverLinks,
  getCaregiverPatients,
  getCaregiverPatientSummary,
  getDoseAnalytics,
  getMedicines,
  getProfile,
  getSchedules,
  getTodayDoses,
  loadSession,
  recordConsent,
  registerAccount,
  resolveDose,
  revokeCaregiverLink,
  signIn,
  updateSchedule,
  type AccountProfile,
  type AuthSession,
  type CaregiverLink,
  type CaregiverPatient,
  type CaregiverPatientSummary,
  type DoseEvent,
  type LinkCodeResponse,
  type Medicine,
  type MedicineSchedule,
  type WeeklyAdherence,
} from "./api.js";
import "./styles.css";

type Screen =
  "welcome" | "auth" | "today" | "analytics" | "medicines" | "scan" | "profile" | "caregiver";
type IconName =
  | "home"
  | "scan"
  | "pill"
  | "user"
  | "menu"
  | "back"
  | "speaker"
  | "arrow"
  | "check"
  | "plus"
  | "clock"
  | "bell"
  | "refresh"
  | "x"
  | "shield"
  | "share"
  | "send";

function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
  };
  const paths: Record<IconName, ReactNode> = {
    home: (
      <>
        <path d="m3 10 9-7 9 7" />
        <path d="M5 9v11h14V9M9 20v-7h6v7" />
      </>
    ),
    scan: (
      <>
        <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" />
        <path d="M7 12h10M9 9v6m6-6v6" />
      </>
    ),
    pill: (
      <>
        <path
          d="m4.9 19.1 14.2-14.2a4.2 4.2 0 0 1 5.9 5.9L10.8 25a4.2 4.2 0 0 1-5.9-5.9Z"
          transform="translate(-2 -2)"
        />
        <path d="m8 8 8 8" />
      </>
    ),
    user: (
      <>
        <circle cx="12" cy="8" r="3.5" />
        <path d="M5 20c.7-3.4 3.2-5.2 7-5.2s6.3 1.8 7 5.2" />
      </>
    ),
    menu: (
      <>
        <path d="M4 7h16M4 12h16M4 17h16" />
      </>
    ),
    back: (
      <>
        <path d="m15 18-6-6 6-6" />
        <path d="M9 12h11" />
      </>
    ),
    speaker: (
      <>
        <path d="M4 10v4h4l5 4V6l-5 4H4Z" />
        <path d="M17 9a5 5 0 0 1 0 6M19 6a9 9 0 0 1 0 12" />
      </>
    ),
    arrow: (
      <>
        <path d="M5 12h14M13 6l6 6-6 6" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    plus: (
      <>
        <path d="M12 5v14M5 12h14" />
      </>
    ),
    clock: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </>
    ),
    bell: (
      <>
        <path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
      </>
    ),
    refresh: (
      <>
        <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
        <path d="M3 3v5h5" />
        <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
        <path d="M16 21h5v-5" />
      </>
    ),
    x: (
      <>
        <path d="M18 6 6 18M6 6l12 12" />
      </>
    ),
    shield: (
      <>
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      </>
    ),
    share: (
      <>
        <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
        <polyline points="16 6 12 2 8 6" />
        <line x1="12" y1="2" x2="12" y2="15" />
      </>
    ),
    send: (
      <>
        <line x1="22" y1="2" x2="11" y2="13" />
        <polygon points="22 2 15 22 11 13 2 9 22 2" />
      </>
    ),
  };
  return <svg {...common}>{paths[name]}</svg>;
}

function formatTime(timeStr: string): string {
  const [h, m] = timeStr.split(":").map(Number);
  if (isNaN(h) || isNaN(m)) return timeStr;
  const period = h >= 12 ? "PM" : "AM";
  const hour = h % 12 || 12;
  return `${hour}:${m.toString().padStart(2, "0")} ${period}`;
}

function formatDoseTime(isoString: string): string {
  try {
    const d = new Date(isoString);
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return isoString;
  }
}

function SafetyNote() {
  return (
    <p className="safety-note">
      MediAlert is a reminder tool and does not replace professional medical advice.
    </p>
  );
}

function Welcome({ onStart }: { onStart: () => void }) {
  const [page, setPage] = useState(0);
  const copy = [
    ["Your Health, On Time", "Gentle reminders and a clearer routine, right when you need them."],
    ["A Little Peace of Mind", "Keep your daily medicines in one simple, easy to follow place."],
    ["Care, Together", "Invite someone you trust to help you stay on track."],
  ];
  return (
    <main className="welcome-screen">
      <header className="welcome-brand">
        <div className="brand-mark">
          <span>✳</span>
        </div>
        <span>MediAlert</span>
      </header>
      <div className="welcome-art" aria-label="Illustration of a medicine capsule and leaves">
        <div className="art-orbit orbit-one" />
        <div className="art-orbit orbit-two" />
        <div className="leaf leaf-left" />
        <div className="leaf leaf-right" />
        <div className="capsule">
          <span />
          <i />
        </div>
        <span className="spark spark-one">✦</span>
        <span className="spark spark-two">✧</span>
      </div>
      <div className="welcome-copy">
        <h1>{copy[page][0]}</h1>
        <p>{copy[page][1]}</p>
      </div>
      <div className="welcome-bottom">
        <div className="pagination" aria-label={`Page ${page + 1} of 3`}>
          {copy.map((_, i) => (
            <span key={i} className={i === page ? "active" : ""} />
          ))}
        </div>
        <button
          className="round-next"
          onClick={() => (page < 2 ? setPage(page + 1) : onStart())}
          aria-label={page < 2 ? "Next" : "Get started"}
        >
          <Icon name="arrow" size={26} />
        </button>
        <button className="text-button skip-button" onClick={onStart}>
          Skip intro
        </button>
      </div>
      <SafetyNote />
    </main>
  );
}

function Auth({
  onAuthenticated,
}: {
  onAuthenticated: (session: AuthSession, profile: AccountProfile) => void;
}) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const isRegister = mode === "register";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (isRegister && password !== confirmPassword) {
      setError("Those passwords do not match yet.");
      return;
    }
    setSubmitting(true);
    try {
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata";
      const session = isRegister
        ? await registerAccount(email.trim(), password, timezone)
        : await signIn(email.trim(), password);
      const profile = await getProfile(session);
      onAuthenticated(session, profile);
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (cause.code === "email_taken")
          setError("An account with this email already exists. Sign in instead.");
        else if (cause.code === "invalid_credentials")
          setError("That email and password do not match. Please try again.");
        else if (cause.code === "FST_ERR_VALIDATION" || cause.status === 400)
          setError("Check your email and password, then try again.");
        else if (cause.code === "network_error")
          setError("We could not reach MediAlert. Check your connection and try again.");
        else setError("Something went wrong. Please try again in a moment.");
      } else {
        setError("Something went wrong. Please try again in a moment.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  function changeMode(next: "login" | "register") {
    setMode(next);
    setError("");
    setPassword("");
    setConfirmPassword("");
  }

  return (
    <main className="auth-screen">
      <header className="auth-brand">
        <span className="brand-mark">✳</span>
        <span>MediAlert</span>
      </header>
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-icon">
          <Icon name="user" size={28} />
        </div>
        <p className="auth-eyebrow">A calmer routine starts here</p>
        <h1 id="auth-title">{isRegister ? "Create your account" : "Welcome back"}</h1>
        <p className="auth-intro">
          {isRegister
            ? "Your medicines and reminders, all in one place."
            : "Sign in to see your reminders and daily plan."}
        </p>
        <div className="auth-switch" role="group" aria-label="Account access">
          <button
            type="button"
            aria-pressed={!isRegister}
            className={!isRegister ? "active" : ""}
            onClick={() => changeMode("login")}
          >
            Sign in
          </button>
          <button
            type="button"
            aria-pressed={isRegister}
            className={isRegister ? "active" : ""}
            onClick={() => changeMode("register")}
          >
            Create account
          </button>
        </div>
        <form className="auth-form" onSubmit={submit}>
          <label htmlFor="auth-email">Email address</label>
          <input
            id="auth-email"
            type="email"
            name="email"
            autoComplete="email"
            autoCapitalize="none"
            inputMode="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
            maxLength={254}
          />
          <div className="password-label">
            <label htmlFor="auth-password">Password</label>
          </div>
          <input
            id="auth-password"
            type="password"
            name="password"
            autoComplete={isRegister ? "new-password" : "current-password"}
            placeholder={isRegister ? "At least 12 characters" : "Enter your password"}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            minLength={isRegister ? 12 : 1}
            maxLength={200}
          />
          {isRegister && (
            <>
              <label htmlFor="auth-confirm-password" className="confirm-label">
                Confirm password
              </label>
              <input
                id="auth-confirm-password"
                type="password"
                name="confirm-password"
                autoComplete="new-password"
                placeholder="Enter it once more"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                required
                minLength={12}
                maxLength={200}
              />
              <p className="field-hint">Use 12 or more characters to keep your account secure.</p>
            </>
          )}
          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}
          <button className="auth-submit" type="submit" disabled={submitting}>
            {submitting ? (
              <>
                <span className="spinner" /> {isRegister ? "Creating account…" : "Signing in…"}
              </>
            ) : isRegister ? (
              "Create account"
            ) : (
              "Sign in"
            )}
          </button>
        </form>
        <p className="auth-privacy">
          <Icon name="check" size={16} /> Your health information is kept private to your account.
        </p>
      </section>
      <p className="auth-footer">Need help? Ask a family member or caregiver you trust.</p>
      <SafetyNote />
    </main>
  );
}

function Donut({ taken, total }: { taken: number; total: number }) {
  const pct = total > 0 ? Math.round((taken / total) * 100) : 0;
  return (
    <div
      className="donut"
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuetext={`${pct}% of today's doses taken`}
      style={{ "--progress": `${pct}%` } as CSSProperties}
    >
      <span>
        {pct}
        <small>%</small>
      </span>
    </div>
  );
}

function Dock({ screen, navigate }: { screen: Screen; navigate: (screen: Screen) => void }) {
  const tabs: { id: Screen; label: string; icon: IconName }[] = [
    { id: "today", label: "Home", icon: "home" },
    { id: "scan", label: "Scan", icon: "scan" },
    { id: "medicines", label: "Medicines", icon: "pill" },
    { id: "profile", label: "Profile", icon: "user" },
  ];
  return (
    <nav className="dock" aria-label="Main navigation">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          className={`dock-item ${screen === tab.id ? "selected" : ""}`}
          onClick={() => navigate(tab.id)}
          aria-current={screen === tab.id ? "page" : undefined}
        >
          <span className="dock-icon">
            <Icon name={tab.icon} size={21} />
          </span>
          <span>{tab.label}</span>
        </button>
      ))}
    </nav>
  );
}

function Today({
  session,
  profile,
  onProfileUpdated,
  onSignOut,
  navigate,
}: {
  session: AuthSession;
  profile: AccountProfile;
  onProfileUpdated: (profile: AccountProfile) => void;
  onSignOut: () => void;
  navigate: (screen: Screen) => void;
}) {
  const [doses, setDoses] = useState<DoseEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [consentRequired, setConsentRequired] = useState(false);
  const [consentLoading, setConsentLoading] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const loadDoses = async () => {
    setLoading(true);
    setError(null);
    setConsentRequired(false);
    try {
      const res = await getTodayDoses(session);
      setDoses(res.doses);
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (cause.code === "consent_required" || cause.status === 403) {
          setConsentRequired(true);
        } else if (cause.status === 401) {
          onSignOut();
        } else {
          setError("Could not reach MediAlert to load today's schedule. Check your connection.");
        }
      } else {
        setError("Could not load today's schedule. Please try again.");
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDoses();
  }, []);

  const handleGrantConsent = async () => {
    setConsentLoading(true);
    try {
      await recordConsent(session);
      const updated = await getProfile(session);
      onProfileUpdated(updated);
      setConsentRequired(false);
      await loadDoses();
    } catch {
      setActionMessage("Could not record consent. Please try again.");
    } finally {
      setConsentLoading(false);
    }
  };

  const handleTakeDose = async (doseId: string) => {
    setResolvingId(doseId);
    setActionMessage(null);
    try {
      await resolveDose(session, doseId, "taken");
      setDoses((prev) =>
        prev.map((d) =>
          d.id === doseId
            ? { ...d, status: "taken" as const, resolvedAt: new Date().toISOString() }
            : d,
        ),
      );
      setActionMessage("✓ Dose recorded as taken. Great job!");
      setTimeout(() => setActionMessage(null), 3500);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "already_resolved") {
        setActionMessage("This dose was already recorded.");
      } else {
        setActionMessage("Could not update dose record. Please try again.");
      }
    } finally {
      setResolvingId(null);
    }
  };

  const handleSkipDose = async (doseId: string) => {
    setResolvingId(doseId);
    setActionMessage(null);
    try {
      await resolveDose(session, doseId, "skipped");
      setDoses((prev) =>
        prev.map((d) =>
          d.id === doseId
            ? { ...d, status: "skipped" as const, resolvedAt: new Date().toISOString() }
            : d,
        ),
      );
      setActionMessage("Dose recorded as skipped.");
      setTimeout(() => setActionMessage(null), 3500);
    } catch {
      setActionMessage("Could not update dose record.");
    } finally {
      setResolvingId(null);
    }
  };

  const totalDoses = doses.length;
  const takenCount = doses.filter((d) => d.status === "taken").length;
  const nextDose = doses.find((d) => d.status === "scheduled" || d.status === "reminded");
  const lastTaken = doses
    .slice()
    .reverse()
    .find((d) => d.status === "taken");
  const name = profile.email.split("@")[0] || "there";

  const readAloud = () => {
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      let text = "";
      if (nextDose) {
        text = `Your next dose is ${nextDose.medicineName} ${nextDose.dosage || ""}, scheduled for ${formatDoseTime(nextDose.scheduledAt)}.`;
      } else if (totalDoses > 0 && takenCount === totalDoses) {
        text = `All ${totalDoses} doses for today have been taken. Great job!`;
      } else if (totalDoses > 0) {
        text = `You have completed ${takenCount} of ${totalDoses} doses today.`;
      } else {
        text = `You have no medicines scheduled for today. Tap Add Medicine to start your schedule.`;
      }
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    }
  };

  return (
    <main className="app-shell">
      <div className="page-content">
        <header className="greeting">
          <div>
            <p className="eyebrow">Good morning!</p>
            <h1>{name}</h1>
          </div>
          <button
            className="circle-button"
            aria-label="Open menu"
            onClick={() => setMenuOpen(!menuOpen)}
          >
            <Icon name="menu" />
          </button>
        </header>

        {menuOpen && (
          <div className="quick-menu">
            <button
              onClick={() => {
                setMenuOpen(false);
                navigate("analytics");
              }}
            >
              Weekly adherence <Icon name="arrow" size={18} />
            </button>
            <button
              onClick={() => {
                setMenuOpen(false);
                navigate("medicines");
              }}
            >
              Your medicines <Icon name="arrow" size={18} />
            </button>
            <button
              onClick={() => {
                setMenuOpen(false);
                navigate("caregiver");
              }}
            >
              Caregiver dashboard <Icon name="arrow" size={18} />
            </button>
            <button
              onClick={() => {
                setMenuOpen(false);
                navigate("profile");
              }}
            >
              Profile and caregivers <Icon name="arrow" size={18} />
            </button>
            <button
              onClick={() => {
                setMenuOpen(false);
                onSignOut();
              }}
              style={{ color: "#dc2626" }}
            >
              Sign out <Icon name="x" size={18} />
            </button>
          </div>
        )}

        {actionMessage && (
          <div className="section-banner banner-success card">
            <span>{actionMessage}</span>
          </div>
        )}

        {consentRequired && (
          <section className="section-banner banner-warning card">
            <div>
              <strong>⚠ Consent Needed for Today's Doses</strong>
              <p>MediAlert needs your agreement to generate your dose schedule and reminders.</p>
            </div>
            <button className="banner-btn" onClick={handleGrantConsent} disabled={consentLoading}>
              {consentLoading ? "Recording…" : "I Agree & Generate Doses"}
            </button>
          </section>
        )}

        {loading ? (
          <div className="empty-card card">
            <span className="spinner spinner-dark" />
            <p>Loading today's schedule…</p>
          </div>
        ) : error ? (
          <div className="empty-card card">
            <span className="empty-icon" style={{ background: "#fee2e2", color: "#dc2626" }}>
              <Icon name="bell" size={32} />
            </span>
            <h2>Unable to load schedule</h2>
            <p>{error}</p>
            <button className="primary-action" onClick={loadDoses}>
              <Icon name="refresh" size={18} /> Try Again
            </button>
          </div>
        ) : totalDoses === 0 ? (
          <section className="empty-card card">
            <span className="empty-icon">
              <Icon name="pill" size={32} />
            </span>
            <h2>No doses scheduled today</h2>
            <p>
              You haven't scheduled any medicines for today yet. Add your medicines and daily dose
              times to get reminders and track your doses.
            </p>
            <button className="primary-action" onClick={() => navigate("medicines")}>
              <Icon name="plus" size={20} /> Add a Medicine
            </button>
          </section>
        ) : (
          <>
            {/* Progress Card */}
            <button
              className="progress-card card"
              onClick={() => navigate("analytics")}
              aria-label="Open weekly adherence"
            >
              <div>
                <span className="card-label">Doses today</span>
                <strong className="dose-count">
                  {takenCount} of {totalDoses}
                </strong>
                <span className="muted">
                  {takenCount === totalDoses ? "All completed!" : "Taken today"}
                </span>
              </div>
              <Donut taken={takenCount} total={totalDoses} />
            </button>

            {/* Next Dose Focus Card */}
            {nextDose ? (
              <section className="next-dose card">
                <div className="dose-meta">
                  <span className="due-dot" />
                  <span>Next dose</span>
                  <span className="meta-divider">·</span>
                  <strong>{formatDoseTime(nextDose.scheduledAt)}</strong>
                </div>
                <h2>
                  {nextDose.medicineName} {nextDose.dosage && <span>{nextDose.dosage}</span>}
                </h2>
                <p className="dose-instruction">
                  Daily dose <span>•</span> {formatDoseTime(nextDose.scheduledAt)}
                </p>
                <div className="dose-actions-row">
                  <button
                    className="primary-action"
                    onClick={() => handleTakeDose(nextDose.id)}
                    disabled={resolvingId === nextDose.id}
                  >
                    {resolvingId === nextDose.id ? (
                      <>
                        <span className="spinner" /> Recording…
                      </>
                    ) : (
                      <>
                        <Icon name="check" size={22} /> I Took This
                      </>
                    )}
                  </button>
                  <button
                    className="skip-action-pill"
                    onClick={() => handleSkipDose(nextDose.id)}
                    disabled={resolvingId === nextDose.id}
                    title="Skip this dose"
                  >
                    Skip
                  </button>
                </div>
              </section>
            ) : (
              <section className="next-dose next-dose-done card">
                <span className="done-icon">
                  <Icon name="check" size={25} />
                </span>
                <div>
                  <span className="card-label">All Doses Complete</span>
                  <h2>Great job today!</h2>
                  <p className="dose-instruction">
                    All {totalDoses} scheduled doses have been taken.
                  </p>
                </div>
              </section>
            )}

            {/* Split Grid */}
            <div className="split-grid">
              <section className="completed-card card">
                <div className="mini-check">
                  <Icon name="check" size={15} />
                </div>
                <span className="card-label">{lastTaken ? "Last taken" : "Status"}</span>
                <strong className="time-label">
                  {lastTaken ? (
                    formatDoseTime(lastTaken.scheduledAt)
                  ) : (
                    <span style={{ fontSize: 16 }}>None yet</span>
                  )}
                </strong>
                <span className="taken-status">
                  {lastTaken ? `✓ ${lastTaken.medicineName}` : "Pending"}
                </span>
              </section>
              <button
                className="voice-card"
                onClick={readAloud}
                aria-live="polite"
                aria-label="Read today's remaining doses aloud"
              >
                <span className="voice-icon">
                  <Icon name="speaker" size={29} />
                </span>
                <strong>Read Aloud</strong>
                <span className="voice-hint">Hear your schedule</span>
              </button>
            </div>

            {/* Today's Schedule List */}
            <section className="up-next">
              <div className="section-heading">
                <h2>Today’s schedule</h2>
                <button className="link-button" onClick={() => navigate("medicines")}>
                  View all
                </button>
              </div>

              {doses.map((d) => {
                const isNext = nextDose?.id === d.id;
                const isComplete = d.status === "taken";
                return (
                  <div key={d.id} className={`schedule-row ${isNext ? "active-row" : ""}`}>
                    <span className="schedule-time">{formatDoseTime(d.scheduledAt)}</span>
                    <span className="schedule-line" />
                    <span className="schedule-name">
                      {d.medicineName}{" "}
                      {d.dosage && (
                        <small style={{ color: "var(--muted)", fontWeight: 500 }}>
                          ({d.dosage})
                        </small>
                      )}
                    </span>
                    <div className="schedule-actions">
                      {isComplete ? (
                        <span className="schedule-state complete">✓ Taken</span>
                      ) : d.status === "skipped" ? (
                        <span className="schedule-state" style={{ color: "var(--muted)" }}>
                          Skipped
                        </span>
                      ) : d.status === "missed" ? (
                        <span className="schedule-state missed">Missed</span>
                      ) : (
                        <>
                          <span className="schedule-state due">Due</span>
                          <button
                            type="button"
                            className="inline-take-btn"
                            disabled={resolvingId === d.id}
                            onClick={() => handleTakeDose(d.id)}
                            aria-label={`Mark ${d.medicineName} as taken`}
                          >
                            Take
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </section>
          </>
        )}
      </div>
      <SafetyNote />
      <Dock screen="today" navigate={navigate} />
    </main>
  );
}

function Analytics({
  session,
  onSignOut,
  navigate,
}: {
  session: AuthSession;
  onSignOut: () => void;
  navigate: (screen: Screen) => void;
}) {
  const [period, setPeriod] = useState<"Daily" | "Weekly">("Weekly");
  const [analytics, setAnalytics] = useState<WeeklyAdherence | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getDoseAnalytics(session);
      setAnalytics(data);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        onSignOut();
      } else {
        setError("Could not load adherence analytics. Check your connection and try again.");
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAnalytics();
  }, []);

  const todayBucket = analytics?.days[analytics.days.length - 1];
  const heroPct =
    period === "Daily" ? (todayBucket?.percentage ?? 0) : (analytics?.percentage ?? 0);
  const heroTaken = period === "Daily" ? (todayBucket?.taken ?? 0) : (analytics?.taken ?? 0);
  const heroTotal = period === "Daily" ? (todayBucket?.total ?? 0) : (analytics?.total ?? 0);
  const heroSkipped = period === "Daily" ? (todayBucket?.skipped ?? 0) : (analytics?.skipped ?? 0);
  const heroMissed = period === "Daily" ? (todayBucket?.missed ?? 0) : (analytics?.missed ?? 0);

  return (
    <main className="app-shell analytics-shell">
      <div className="page-content">
        <header className="analytics-header">
          <button
            className="back-button"
            onClick={() => navigate("today")}
            aria-label="Back to today"
          >
            <Icon name="back" />
          </button>
          <h1>Weekly Adherence</h1>
          <button className="circle-button" onClick={loadAnalytics} aria-label="Refresh analytics">
            <Icon name="refresh" size={18} />
          </button>
        </header>

        {loading ? (
          <div className="empty-card card">
            <span className="spinner spinner-dark" />
            <p>Calculating your adherence…</p>
          </div>
        ) : error ? (
          <div className="empty-card card">
            <p className="auth-error">{error}</p>
            <button className="primary-action" onClick={loadAnalytics}>
              <Icon name="refresh" size={18} /> Try Again
            </button>
          </div>
        ) : !analytics || analytics.total === 0 ? (
          <section className="empty-card card">
            <span className="empty-icon">
              <Icon name="pill" size={32} />
            </span>
            <h2>No dose history yet</h2>
            <p>
              Add your medicines and start recording doses to see your 7-day adherence trend here.
            </p>
            <button className="primary-action" onClick={() => navigate("medicines")}>
              <Icon name="plus" size={20} /> Add a Medicine
            </button>
          </section>
        ) : (
          <>
            <section className="metric-card card">
              <span className="metric-emoji">✳</span>
              <strong>{heroPct}%</strong>
              <span>{period === "Daily" ? "Today's adhere rate" : "7-day adhere rate"}</span>
              <div className="metric-foot">
                <span className="trend-up">
                  {heroTaken} of {heroTotal}
                </span>{" "}
                scheduled doses taken
              </div>
            </section>
            <section className="trend-card card">
              <div className="section-heading">
                <div>
                  <h2>Adherence trend</h2>
                  <p>Last 7 days in your timezone</p>
                </div>
              </div>
              <div className="week-bars" aria-label="7-day daily adherence breakdown">
                {analytics.days.map((day) => (
                  <div key={day.date} className="week-bar-col">
                    <span className="week-bar-pct">
                      {day.total > 0 ? `${day.percentage}%` : "–"}
                    </span>
                    <div className="week-bar-track">
                      <div
                        className="week-bar-fill"
                        style={{ height: `${day.total > 0 ? day.percentage : 0}%` }}
                      />
                    </div>
                    <span className="week-bar-day">{formatShortDay(day.date)}</span>
                  </div>
                ))}
              </div>
            </section>
            <section className="breakdown" aria-label="Dose breakdown">
              <div className="breakdown-card card">
                <span className="breakdown-dot teal" />
                <strong>{heroTaken}</strong>
                <span>Taken</span>
              </div>
              <div className="breakdown-card card">
                <span className="breakdown-dot amber" />
                <strong>{heroSkipped}</strong>
                <span>Skipped</span>
              </div>
              <div className="breakdown-card card">
                <span className="breakdown-dot coral" />
                <strong>{heroMissed}</strong>
                <span>Missed</span>
              </div>
            </section>
          </>
        )}

        <div className="switcher-group">
          <div className="switcher" role="group" aria-label="Time range">
            {(["Daily", "Weekly"] as const).map((item) => (
              <button
                key={item}
                onClick={() => setPeriod(item)}
                className={period === item ? "active" : ""}
              >
                {item}
              </button>
            ))}
          </div>
          <button
            className="caregiver-switch"
            onClick={() => {
              navigate("caregiver");
            }}
          >
            Caregiver
          </button>
        </div>
      </div>
      <SafetyNote />
      <Dock screen="analytics" navigate={navigate} />
    </main>
  );
}

function formatShortDay(dateStr: string): string {
  try {
    const d = new Date(`${dateStr}T00:00:00Z`);
    return d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  } catch {
    return dateStr.slice(5);
  }
}

function CaregiverDashboard({
  session,
  onSignOut,
  navigate,
}: {
  session: AuthSession;
  onSignOut: () => void;
  navigate: (screen: Screen) => void;
}) {
  const [patients, setPatients] = useState<CaregiverPatient[]>([]);
  const [selectedPatientId, setSelectedPatientId] = useState<string | null>(null);
  const [summary, setSummary] = useState<CaregiverPatientSummary | null>(null);
  const [loadingPatients, setLoadingPatients] = useState(true);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPatients = async () => {
    setLoadingPatients(true);
    setError(null);
    try {
      const list = await getCaregiverPatients(session);
      setPatients(list);
      if (list.length > 0) {
        setSelectedPatientId((prev) =>
          prev && list.some((p) => p.id === prev) ? prev : list[0].id,
        );
      } else {
        setSelectedPatientId(null);
        setSummary(null);
      }
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) {
        onSignOut();
      } else {
        setError("Could not load linked patients. Check your connection and try again.");
      }
    } finally {
      setLoadingPatients(false);
    }
  };

  const loadSummary = async (patientId: string) => {
    setLoadingSummary(true);
    setError(null);
    try {
      const data = await getCaregiverPatientSummary(session, patientId);
      setSummary(data);
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (cause.status === 401) {
          onSignOut();
        } else if (cause.status === 403) {
          setError("You no longer have active caregiver access for this patient.");
          setSummary(null);
        } else {
          setError("Could not load patient summary. Please try again.");
        }
      } else {
        setError("Could not load patient summary. Please try again.");
      }
    } finally {
      setLoadingSummary(false);
    }
  };

  useEffect(() => {
    void loadPatients();
  }, []);

  useEffect(() => {
    if (selectedPatientId) {
      void loadSummary(selectedPatientId);
    }
  }, [selectedPatientId]);

  const doseBadge = (status: DoseEvent["status"]) => {
    if (status === "taken") return { label: "Taken", cls: "success" };
    if (status === "missed") return { label: "Missed", cls: "danger" };
    if (status === "skipped") return { label: "Skipped", cls: "muted" };
    return { label: "Pending", cls: "warning" };
  };

  return (
    <main className="app-shell analytics-shell">
      <div className="page-content">
        <header className="analytics-header">
          <button
            className="back-button"
            onClick={() => navigate("today")}
            aria-label="Back to today"
          >
            <Icon name="back" />
          </button>
          <h1>Caregiver View</h1>
          <button
            className="circle-button"
            onClick={() => (selectedPatientId ? loadSummary(selectedPatientId) : loadPatients())}
            aria-label="Refresh caregiver summary"
          >
            <Icon name="refresh" size={18} />
          </button>
        </header>

        {loadingPatients ? (
          <div className="empty-card card">
            <span className="spinner spinner-dark" />
            <p>Loading your linked patients…</p>
          </div>
        ) : error && patients.length === 0 ? (
          <div className="empty-card card">
            <p className="auth-error">{error}</p>
            <button className="primary-action" onClick={loadPatients}>
              <Icon name="refresh" size={18} /> Try Again
            </button>
          </div>
        ) : patients.length === 0 ? (
          <section className="empty-card card">
            <span className="empty-icon">
              <Icon name="user" size={32} />
            </span>
            <h2>No linked patients yet</h2>
            <p>
              Ask a patient to share a caregiver invite link with you, or manage your caregiver
              links in Profile.
            </p>
            <button className="primary-action" onClick={() => navigate("profile")}>
              <Icon name="user" size={20} /> Go to Profile & Links
            </button>
          </section>
        ) : (
          <>
            {patients.length > 1 && (
              <div className="caregiver-selector" role="group" aria-label="Select patient">
                {patients.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`patient-chip ${selectedPatientId === p.id ? "active" : ""}`}
                    onClick={() => setSelectedPatientId(p.id)}
                  >
                    {p.name || p.email || `Patient ${p.id.slice(0, 8)}`}
                  </button>
                ))}
              </div>
            )}

            {error && (
              <div className="section-banner banner-warning card">
                <span>{error}</span>
                <button
                  className="banner-btn"
                  onClick={() =>
                    selectedPatientId ? loadSummary(selectedPatientId) : loadPatients()
                  }
                >
                  Retry
                </button>
              </div>
            )}

            {loadingSummary || !summary ? (
              <div className="empty-card card">
                <span className="spinner spinner-dark" />
                <p>Loading patient adherence summary…</p>
              </div>
            ) : (
              <>
                <section className="profile-card card" style={{ padding: "16px 20px" }}>
                  <div className="profile-user-row">
                    <div className="profile-avatar">
                      <Icon name="user" size={24} />
                    </div>
                    <div className="profile-info">
                      <h2>{summary.patient.name || summary.patient.email || "Patient"}</h2>
                      <p>
                        Read-only summary • {summary.date} ({summary.patient.timezone})
                      </p>
                    </div>
                    <span className="status-pill success">Active Link</span>
                  </div>
                </section>

                {/* a) Open Alerts Card */}
                {summary.openAlerts.length > 0 ? (
                  <section className="alert-bento card" aria-label="Open missed-dose alerts">
                    <div className="alert-bento-head">
                      <h2>Open Alerts ({summary.openAlerts.length})</h2>
                      <span className="status-pill danger">Attention</span>
                    </div>
                    {summary.openAlerts.map((alert) => (
                      <div key={alert.id} className="alert-item">
                        <div>
                          <strong>{alert.medicineName}</strong>
                          <span>
                            Three consecutive scheduled dose events marked missed • Opened{" "}
                            {new Date(alert.openedAt).toLocaleDateString()}
                          </span>
                        </div>
                        <span className="status-pill danger">Open</span>
                      </div>
                    ))}
                    <p className="field-hint">
                      This is a count of missed scheduled events, not a medical assessment.
                    </p>
                  </section>
                ) : (
                  <section className="alert-bento-calm card" aria-label="No open alerts">
                    <Icon name="check" size={18} />
                    <span>No open missed-dose alerts for this patient.</span>
                  </section>
                )}

                {/* b) 7-Day Adherence Card */}
                <section className="metric-card card" style={{ alignItems: "stretch" }}>
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      textAlign: "center",
                    }}
                  >
                    <span className="card-label">7-Day Adherence</span>
                    <strong>{summary.weeklyAdherence.percentage}%</strong>
                    <span className="muted" style={{ fontSize: 13 }}>
                      {summary.weeklyAdherence.taken} of {summary.weeklyAdherence.total} doses taken
                    </span>
                  </div>

                  <div className="breakdown" style={{ marginTop: 16 }}>
                    <div className="breakdown-card card" style={{ minHeight: 82 }}>
                      <span className="breakdown-dot teal" />
                      <strong>{summary.weeklyAdherence.taken}</strong>
                      <span>Taken</span>
                    </div>
                    <div className="breakdown-card card" style={{ minHeight: 82 }}>
                      <span className="breakdown-dot amber" />
                      <strong>{summary.weeklyAdherence.skipped}</strong>
                      <span>Skipped</span>
                    </div>
                    <div className="breakdown-card card" style={{ minHeight: 82 }}>
                      <span className="breakdown-dot coral" />
                      <strong>{summary.weeklyAdherence.missed}</strong>
                      <span>Missed</span>
                    </div>
                  </div>

                  <div className="week-bars" aria-label="7-day daily adherence breakdown">
                    {summary.weeklyAdherence.days.map((day) => (
                      <div key={day.date} className="week-bar-col">
                        <span className="week-bar-pct">
                          {day.total > 0 ? `${day.percentage}%` : "–"}
                        </span>
                        <div className="week-bar-track">
                          <div
                            className="week-bar-fill"
                            style={{ height: `${day.total > 0 ? day.percentage : 0}%` }}
                          />
                        </div>
                        <span className="week-bar-day">{formatShortDay(day.date)}</span>
                      </div>
                    ))}
                  </div>
                </section>

                {/* c) Today's Dose Schedule Card */}
                <section className="profile-card card">
                  <div className="section-heading">
                    <h2>Today’s Dose Schedule</h2>
                    <span className="card-label">{summary.todayDoses.length} doses</span>
                  </div>
                  {summary.todayDoses.length === 0 ? (
                    <p className="field-hint" style={{ margin: 0 }}>
                      No doses scheduled for today.
                    </p>
                  ) : (
                    <div>
                      {summary.todayDoses.map((dose) => {
                        const badge = doseBadge(dose.status);
                        return (
                          <div key={dose.id} className="schedule-row">
                            <span className="schedule-time">
                              {formatDoseTime(dose.scheduledAt)}
                            </span>
                            <span className="schedule-line" />
                            <span className="schedule-name">
                              {dose.medicineName}{" "}
                              {dose.dosage && (
                                <small style={{ color: "var(--muted)", fontWeight: 500 }}>
                                  ({dose.dosage})
                                </small>
                              )}
                            </span>
                            <span className={`status-pill ${badge.cls}`}>{badge.label}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* d) Active Medicines & Schedules Summary Card */}
                <section className="profile-card card">
                  <div className="section-heading">
                    <h2>Active Medicines</h2>
                    <span className="card-label">{summary.activeMedicines.length} total</span>
                  </div>
                  {summary.activeMedicines.length === 0 ? (
                    <p className="field-hint" style={{ margin: 0 }}>
                      No active medicines on this patient&apos;s schedule.
                    </p>
                  ) : (
                    <div>
                      {summary.activeMedicines.map((med) => (
                        <div key={med.id} className="caregiver-med-row">
                          <div className="caregiver-med-head">
                            <strong>{med.name}</strong>
                            {med.dosage && <span className="dosage-tag">{med.dosage}</span>}
                          </div>
                          {med.notes && (
                            <p className="medicine-notes" style={{ padding: "8px 12px" }}>
                              {med.notes}
                            </p>
                          )}
                          {med.schedules && med.schedules.length > 0 ? (
                            <div>
                              {med.schedules.flatMap((sched) =>
                                sched.frequency !== "daily" ? (
                                  <p className="auth-error" key={sched.id}>
                                    Unsupported recurrence ({sched.frequency}); reminders are not
                                    generated.
                                  </p>
                                ) : (
                                  sched.timesLocal.map((t) => (
                                    <span key={`${sched.id}-${t}`} className="dose-time-pill">
                                      <Icon name="clock" size={14} /> {formatTime(t)}
                                    </span>
                                  ))
                                ),
                              )}
                            </div>
                          ) : (
                            <span className="field-hint">No dose times set</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </div>
      <SafetyNote />
      <Dock screen="caregiver" navigate={navigate} />
    </main>
  );
}

function MedicinesScreen({
  session,
  profile,
  onProfileUpdated,
  navigate,
}: {
  session: AuthSession;
  profile: AccountProfile;
  onProfileUpdated: (profile: AccountProfile) => void;
  navigate: (screen: Screen) => void;
}) {
  const [medicines, setMedicines] = useState<Medicine[]>([]);
  const [schedulesMap, setSchedulesMap] = useState<Record<string, MedicineSchedule[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<{
    medicineId: string;
    schedule: MedicineSchedule;
  } | null>(null);
  const [actionMedicineId, setActionMedicineId] = useState<string | null>(null);
  const [consentLoading, setConsentLoading] = useState(false);

  // Form state
  const [name, setName] = useState("");
  const [dosage, setDosage] = useState("");
  const [notes, setNotes] = useState("");
  const [selectedTimes, setSelectedTimes] = useState<string[]>(["08:00"]);
  const [customTime, setCustomTime] = useState("");
  const [dailyConfirmation, setDailyConfirmation] = useState(false);
  const [startsOn, setStartsOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [hasEndDate, setHasEndDate] = useState(false);
  const [endsOn, setEndsOn] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");

  const loadData = async () => {
    setLoading(true);
    setError("");
    try {
      const list = await getMedicines(session);
      setMedicines(list);
      const entries = await Promise.all(
        list.map(async (m) => {
          try {
            const s = await getSchedules(session, m.id);
            return [m.id, s] as const;
          } catch {
            return [m.id, []] as const;
          }
        }),
      );
      setSchedulesMap(Object.fromEntries(entries));
    } catch {
      setError("Unable to load medicines. Please check your connection.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleGrantConsent = async () => {
    setConsentLoading(true);
    try {
      await recordConsent(session);
      const updated = await getProfile(session);
      onProfileUpdated(updated);
    } catch {
      alert("Could not record consent right now. Please try again.");
    } finally {
      setConsentLoading(false);
    }
  };

  const togglePresetTime = (time: string) => {
    if (selectedTimes.includes(time)) {
      if (selectedTimes.length > 1) {
        setSelectedTimes(selectedTimes.filter((t) => t !== time));
      }
    } else {
      setSelectedTimes([...selectedTimes, time].sort());
    }
  };

  const addCustomTime = () => {
    if (!customTime) return;
    if (!selectedTimes.includes(customTime)) {
      setSelectedTimes([...selectedTimes, customTime].sort());
    }
    setCustomTime("");
  };

  const removeTime = (time: string) => {
    if (selectedTimes.length <= 1) {
      setFormError("At least one dose time is required for your schedule.");
      return;
    }
    setFormError("");
    setSelectedTimes(selectedTimes.filter((t) => t !== time));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!editingSchedule && !name.trim()) {
      setFormError("Please enter the medicine name.");
      return;
    }
    if (selectedTimes.length === 0) {
      setFormError("Please select at least one daily dose time.");
      return;
    }
    if (!dailyConfirmation) {
      setFormError("Confirm this medicine is prescribed to be taken daily.");
      return;
    }
    if (hasEndDate && endsOn && endsOn < startsOn) {
      setFormError("End date cannot be earlier than the start date.");
      return;
    }

    setSubmitting(true);
    try {
      if (!profile.consentGiven) {
        await recordConsent(session);
        const updated = await getProfile(session);
        onProfileUpdated(updated);
      }

      if (editingSchedule) {
        const updatedSchedule = await updateSchedule(
          session,
          editingSchedule.medicineId,
          editingSchedule.schedule.id,
          {
            timesLocal: selectedTimes,
            frequency: "daily",
            startsOn,
            endsOn: hasEndDate && endsOn ? endsOn : undefined,
          },
        );
        setSchedulesMap((prev) => ({
          ...prev,
          [editingSchedule.medicineId]: (prev[editingSchedule.medicineId] ?? []).map((item) =>
            item.id === updatedSchedule.id ? updatedSchedule : item,
          ),
        }));
        setShowAddModal(false);
        setEditingSchedule(null);
        return;
      }

      const newMed = await createMedicine(session, {
        name: name.trim(),
        dosage: dosage.trim() || undefined,
        notes: notes.trim() || undefined,
      });

      const newSchedule = await createSchedule(session, newMed.id, {
        timesLocal: selectedTimes,
        frequency: "daily",
        startsOn,
        endsOn: hasEndDate && endsOn ? endsOn : undefined,
      });

      setMedicines((prev) => [...prev, newMed]);
      setSchedulesMap((prev) => ({ ...prev, [newMed.id]: [newSchedule] }));

      setName("");
      setDosage("");
      setNotes("");
      setSelectedTimes(["08:00"]);
      setCustomTime("");
      setDailyConfirmation(false);
      setHasEndDate(false);
      setEndsOn("");
      setShowAddModal(false);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "consent_required") {
        setFormError("Consent is required before scheduling medicines. Tap 'Give Consent' above.");
      } else {
        setFormError(
          editingSchedule
            ? "Failed to save the schedule. Please check the fields and try again."
            : "Failed to save medicine. Please check the fields and try again.",
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const editSchedule = (medicineId: string, schedule: MedicineSchedule) => {
    setEditingSchedule({ medicineId, schedule });
    setSelectedTimes(schedule.timesLocal);
    setDailyConfirmation(schedule.frequency === "daily");
    setStartsOn(schedule.startsOn);
    setHasEndDate(schedule.endsOn !== null);
    setEndsOn(schedule.endsOn ?? "");
    setFormError("");
    setShowAddModal(true);
  };

  const startNewMedicine = () => {
    setEditingSchedule(null);
    setName("");
    setDosage("");
    setNotes("");
    setSelectedTimes(["08:00"]);
    setDailyConfirmation(false);
    setStartsOn(new Date().toISOString().slice(0, 10));
    setHasEndDate(false);
    setEndsOn("");
    setFormError("");
    setShowAddModal(true);
  };

  const removeMedicine = async (medicine: Medicine) => {
    if (!window.confirm(`Delete ${medicine.name} and stop its future reminders?`)) return;
    setActionMedicineId(medicine.id);
    setError("");
    try {
      await deleteMedicine(session, medicine.id);
      setMedicines((current) => current.filter((item) => item.id !== medicine.id));
      setSchedulesMap((current) => {
        const next = { ...current };
        delete next[medicine.id];
        return next;
      });
    } catch {
      setError("Could not delete this medicine. Please try again.");
    } finally {
      setActionMedicineId(null);
    }
  };

  return (
    <main className="app-shell">
      <div className="page-content">
        <header className="greeting">
          <div>
            <p className="eyebrow">Routine & Prescriptions</p>
            <h1>Your Medicines</h1>
          </div>
          <div className="meds-header-action">
            <button className="add-btn-pill" onClick={startNewMedicine} aria-label="Add a medicine">
              <Icon name="plus" size={18} /> Add
            </button>
          </div>
        </header>

        {!profile.consentGiven && (
          <section className="section-banner banner-warning card">
            <div>
              <strong>⚠ Reminder Consent Required</strong>
              <p>MediAlert needs your agreement to store daily schedules and send reminders.</p>
            </div>
            <button className="banner-btn" onClick={handleGrantConsent} disabled={consentLoading}>
              {consentLoading ? "Recording…" : "I Agree & Enable Reminders"}
            </button>
          </section>
        )}

        {loading ? (
          <div className="empty-card card">
            <span className="spinner spinner-dark" />
            <p>Loading your medicine schedule…</p>
          </div>
        ) : error ? (
          <div className="empty-card card">
            <p className="auth-error">{error}</p>
            <button className="primary-action" onClick={loadData}>
              Try Again
            </button>
          </div>
        ) : medicines.length === 0 ? (
          <section className="empty-card card">
            <span className="empty-icon">
              <Icon name="pill" size={32} />
            </span>
            <h2>No medicines added yet</h2>
            <p>
              Keep your daily doses and schedules together in one clear place. You'll get timely
              reminders for each dose.
            </p>
            <button className="primary-action" onClick={startNewMedicine}>
              <Icon name="plus" size={20} /> Add Your First Medicine
            </button>
          </section>
        ) : (
          <div className="page-content">
            {medicines.map((med) => {
              const schedules = schedulesMap[med.id] || [];
              const latestSchedule = schedules[schedules.length - 1];
              return (
                <section key={med.id} className="medicine-card card">
                  <div className="medicine-card-top">
                    <div className="medicine-title-group">
                      <div className="medicine-icon">
                        <Icon name="pill" size={24} />
                      </div>
                      <div>
                        <h3>{med.name}</h3>
                        {med.dosage && <span className="dosage-tag">{med.dosage}</span>}
                      </div>
                    </div>
                  </div>

                  {med.notes && <p className="medicine-notes">{med.notes}</p>}

                  <div>
                    <div className="schedule-times-header">
                      <span>
                        {!latestSchedule || latestSchedule.frequency === "daily"
                          ? "Daily Dose Times"
                          : "Schedule"}
                      </span>
                      <span>
                        {!latestSchedule || latestSchedule.frequency === "daily"
                          ? "Daily"
                          : "Unsupported"}
                      </span>
                    </div>
                    {latestSchedule && latestSchedule.frequency !== "daily" ? (
                      <p className="auth-error">
                        Unsupported recurrence ({latestSchedule.frequency}); reminders are not
                        generated. Edit this to a daily schedule to resume reminders.
                      </p>
                    ) : latestSchedule && latestSchedule.timesLocal?.length > 0 ? (
                      <div className="time-pill-row" style={{ marginTop: 8 }}>
                        {latestSchedule.timesLocal.map((time) => (
                          <span key={time} className="dose-time-pill">
                            <Icon name="clock" size={14} /> {formatTime(time)}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="field-hint">No dose times scheduled yet.</p>
                    )}
                  </div>

                  {latestSchedule && (
                    <div className="dose-meta-row">
                      <span>Started: {latestSchedule.startsOn}</span>
                      <span className="meta-dot">•</span>
                      <span>
                        {latestSchedule.endsOn ? `Ends: ${latestSchedule.endsOn}` : "Ongoing"}
                      </span>
                    </div>
                  )}
                  <div className="medicine-card-actions">
                    {latestSchedule && (
                      <button
                        className="secondary-btn"
                        onClick={() => editSchedule(med.id, latestSchedule)}
                      >
                        {latestSchedule.frequency === "daily"
                          ? "Edit daily schedule"
                          : "Replace with daily schedule"}
                      </button>
                    )}
                    <button
                      className="danger-btn"
                      disabled={actionMedicineId === med.id}
                      onClick={() => removeMedicine(med)}
                    >
                      {actionMedicineId === med.id ? "Deleting…" : "Delete medicine"}
                    </button>
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </div>

      {showAddModal && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setShowAddModal(false);
            setEditingSchedule(null);
          }}
        >
          <div
            className="modal-sheet"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-labelledby="modal-title"
          >
            <div className="modal-header">
              <h2 id="modal-title">{editingSchedule ? "Edit Daily Schedule" : "Add Medicine"}</h2>
              <button
                className="close-btn"
                onClick={() => {
                  setShowAddModal(false);
                  setEditingSchedule(null);
                }}
                aria-label="Close"
              >
                <Icon name="x" size={20} />
              </button>
            </div>

            <form className="modal-form" onSubmit={handleSubmit}>
              {!editingSchedule && (
                <div className="form-group">
                  <label htmlFor="med-name">Medicine Name *</label>
                  <input
                    id="med-name"
                    type="text"
                    placeholder="e.g. Metformin, Amlodipine"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    maxLength={120}
                    autoFocus
                  />
                </div>
              )}

              {!editingSchedule && (
                <div className="form-group">
                  <label htmlFor="med-dosage">Dosage / Strength</label>
                  <input
                    id="med-dosage"
                    type="text"
                    placeholder="e.g. 500mg, 1 tablet"
                    value={dosage}
                    onChange={(e) => setDosage(e.target.value)}
                    maxLength={60}
                  />
                </div>
              )}

              {!editingSchedule && (
                <div className="form-group">
                  <label htmlFor="med-notes">Instructions / Notes</label>
                  <textarea
                    id="med-notes"
                    placeholder="e.g. Take after lunch with a glass of water"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    maxLength={500}
                  />
                </div>
              )}

              <div className="form-group">
                <label>Daily Dose Times *</label>
                <p className="field-hint" style={{ margin: "0 0 6px" }}>
                  Daily schedules only. Weekly and as-needed medicines are unsupported; do not enter
                  them as daily.
                </p>
                <label
                  htmlFor="daily-confirmation"
                  style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: "pointer" }}
                >
                  <input
                    id="daily-confirmation"
                    type="checkbox"
                    checked={dailyConfirmation}
                    onChange={(e) => setDailyConfirmation(e.target.checked)}
                    required
                    style={{ width: 18, height: 18, minHeight: "auto", marginTop: 2 }}
                  />
                  <span>I confirm this medicine is prescribed to be taken daily.</span>
                </label>
                <div className="preset-time-row">
                  {[
                    ["08:00", "Morning (8:00 AM)"],
                    ["13:00", "Noon (1:00 PM)"],
                    ["18:00", "Evening (6:00 PM)"],
                    ["21:00", "Night (9:00 PM)"],
                  ].map(([val, label]) => {
                    const active = selectedTimes.includes(val);
                    return (
                      <button
                        key={val}
                        type="button"
                        className={`preset-time-btn ${active ? "active" : ""}`}
                        onClick={() => togglePresetTime(val)}
                      >
                        {active ? "✓ " : "+ "}
                        {label}
                      </button>
                    );
                  })}
                </div>

                <div className="time-add-row">
                  <input
                    type="time"
                    value={customTime}
                    onChange={(e) => setCustomTime(e.target.value)}
                    aria-label="Custom dose time"
                  />
                  <button type="button" className="time-add-btn" onClick={addCustomTime}>
                    + Add Time
                  </button>
                </div>

                <div className="time-pill-row" style={{ marginTop: 8 }}>
                  {selectedTimes.map((t) => (
                    <span key={t} className="removable-pill">
                      <Icon name="clock" size={14} /> {formatTime(t)}
                      <button
                        type="button"
                        className="pill-remove-btn"
                        onClick={() => removeTime(t)}
                        aria-label={`Remove ${t}`}
                      >
                        ✕
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="med-start">Schedule Start Date *</label>
                <input
                  id="med-start"
                  type="date"
                  value={startsOn}
                  onChange={(e) => setStartsOn(e.target.value)}
                  required
                />
              </div>

              <div className="form-group">
                <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={hasEndDate}
                    onChange={(e) => setHasEndDate(e.target.checked)}
                    style={{ width: 18, height: 18, minHeight: "auto" }}
                  />
                  <span>Has an end date (e.g. antibiotics course)</span>
                </label>
                {hasEndDate && (
                  <input
                    type="date"
                    value={endsOn}
                    onChange={(e) => setEndsOn(e.target.value)}
                    min={startsOn}
                    style={{ marginTop: 6 }}
                  />
                )}
              </div>

              {formError && <p className="auth-error">{formError}</p>}

              <button className="primary-action" type="submit" disabled={submitting}>
                {submitting ? (
                  <>
                    <span className="spinner" />
                    {editingSchedule ? "Saving Schedule…" : "Saving Medicine…"}
                  </>
                ) : editingSchedule ? (
                  "Save Schedule"
                ) : (
                  "Save Medicine & Schedule"
                )}
              </button>
            </form>
          </div>
        </div>
      )}

      <SafetyNote />
      <Dock screen="medicines" navigate={navigate} />
    </main>
  );
}

function ProfileScreen({
  session,
  profile,
  onProfileUpdated,
  onSignOut,
  navigate,
}: {
  session: AuthSession;
  profile: AccountProfile;
  onProfileUpdated: (profile: AccountProfile) => void;
  onSignOut: () => void;
  navigate: (screen: Screen) => void;
}) {
  const [links, setLinks] = useState<CaregiverLink[]>([]);
  const [linksLoading, setLinksLoading] = useState(true);
  const [inviteData, setInviteData] = useState<LinkCodeResponse | null>(null);
  const [tgLinkData, setTgLinkData] = useState<LinkCodeResponse | null>(null);
  const [inviteLoading, setInviteLoading] = useState(false);
  const [tgLoading, setTgLoading] = useState(false);
  const [consentLoading, setConsentLoading] = useState(false);
  const [actionLinkId, setActionLinkId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadLinks = async () => {
    setLinksLoading(true);
    try {
      const list = await getCaregiverLinks(session);
      setLinks(list);
    } catch {
      // Ignore initial background link error
    } finally {
      setLinksLoading(false);
    }
  };

  useEffect(() => {
    loadLinks();
  }, []);

  const handleCreateTelegramLink = async () => {
    setTgLoading(true);
    setMessage(null);
    try {
      const res = await createTelegramLinkCode(session);
      setTgLinkData(res);
    } catch {
      setMessage("Could not generate Telegram link code. Try again in a moment.");
    } finally {
      setTgLoading(false);
    }
  };

  const handleGrantConsent = async () => {
    setConsentLoading(true);
    setMessage(null);
    try {
      await recordConsent(session);
      const updated = await getProfile(session);
      onProfileUpdated(updated);
      setMessage("Consent successfully recorded.");
    } catch {
      setMessage("Could not record consent right now.");
    } finally {
      setConsentLoading(false);
    }
  };

  const handleCreateCaregiverInvite = async () => {
    setInviteLoading(true);
    setMessage(null);
    try {
      const res = await createCaregiverInvite(session);
      setInviteData(res);
    } catch {
      setMessage("Could not create caregiver invite. Try again in a moment.");
    } finally {
      setInviteLoading(false);
    }
  };

  const handleApproveLink = async (linkId: string) => {
    setActionLinkId(linkId);
    setMessage(null);
    try {
      await approveCaregiverLink(session, linkId);
      setLinks((prev) =>
        prev.map((l) => (l.id === linkId ? { ...l, status: "active" as const } : l)),
      );
      setMessage("Caregiver link approved.");
    } catch {
      setMessage("Could not approve caregiver link. Please try again.");
    } finally {
      setActionLinkId(null);
    }
  };

  const handleRevokeLink = async (linkId: string) => {
    if (!window.confirm("Are you sure you want to revoke this caregiver's access?")) {
      return;
    }
    setActionLinkId(linkId);
    setMessage(null);
    try {
      await revokeCaregiverLink(session, linkId);
      setLinks((prev) =>
        prev.map((l) => (l.id === linkId ? { ...l, status: "revoked" as const } : l)),
      );
      setMessage("Caregiver access revoked.");
    } catch {
      setMessage("Could not revoke caregiver link.");
    } finally {
      setActionLinkId(null);
    }
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard?.writeText(text);
    setMessage(`${label} copied to clipboard!`);
    setTimeout(() => setMessage(null), 3000);
  };

  return (
    <main className="app-shell">
      <div className="page-content">
        <header className="greeting">
          <div>
            <p className="eyebrow">Settings & Support</p>
            <h1>Your Care Profile</h1>
          </div>
          <button className="signout-btn" onClick={onSignOut} aria-label="Sign out">
            Sign out
          </button>
        </header>

        {message && (
          <div className="section-banner banner-success card">
            <span>{message}</span>
          </div>
        )}

        {/* Account Details Card */}
        <section className="profile-card card">
          <div className="profile-user-row">
            <div className="profile-avatar">
              <Icon name="user" size={26} />
            </div>
            <div className="profile-info">
              <h2>{profile.email}</h2>
              <p>
                Role: <span style={{ textTransform: "capitalize" }}>{profile.role}</span> •
                Timezone: {profile.timezone}
              </p>
            </div>
          </div>
        </section>

        {/* Telegram Linking Card */}
        <section className="profile-card card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <p className="card-label">Notification Channel</p>
              <h2 style={{ margin: "2px 0 0", fontSize: 20, fontWeight: 800 }}>Telegram Bot</h2>
            </div>
            <span className={`status-pill ${profile.telegramLinked ? "success" : "warning"}`}>
              {profile.telegramLinked ? "✓ Connected" : "⚠ Not Linked"}
            </span>
          </div>

          <p style={{ margin: 0, color: "var(--muted)", fontSize: 14, lineHeight: 1.45 }}>
            {profile.telegramLinked
              ? "Your Telegram account is connected. You receive automated medication reminders and one-tap 'Taken' and 'Skipped' confirmation buttons in Telegram."
              : "Connect your Telegram account so MediAlert can send reminders at your dose times and alert your caregivers if doses are missed."}
          </p>

          {!profile.telegramLinked ? (
            <div>
              <button
                className="primary-action"
                onClick={handleCreateTelegramLink}
                disabled={tgLoading}
              >
                {tgLoading ? "Generating Link…" : "Connect Telegram Account"}
              </button>
            </div>
          ) : (
            <button
              className="secondary-btn"
              onClick={handleCreateTelegramLink}
              disabled={tgLoading}
            >
              Re-link or Switch Telegram Account
            </button>
          )}

          {tgLinkData && (
            <div className="link-code-card">
              <span className="card-label">Your One-Time Link Code</span>
              <span className="code-display">{tgLinkData.code}</span>
              <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
                Open MediAlert Bot in Telegram and send this code, or tap the button below:
              </p>
              <div className="btn-group-row">
                <a
                  href={tgLinkData.link}
                  target="_blank"
                  rel="noreferrer"
                  className="primary-action"
                  style={{ textDecoration: "none" }}
                >
                  <Icon name="send" size={18} /> Open in Telegram
                </a>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => copyToClipboard(tgLinkData.link, "Telegram bot link")}
                >
                  <Icon name="share" size={16} /> Copy
                </button>
              </div>
              <span style={{ fontSize: 11, color: "var(--muted)" }}>
                Code expires in 15 minutes.
              </span>
            </div>
          )}
        </section>

        {/* Consent Status Card */}
        <section className="profile-card card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <p className="card-label">Terms & Privacy</p>
              <h2 style={{ margin: "2px 0 0", fontSize: 20, fontWeight: 800 }}>
                Medical Notice Consent
              </h2>
            </div>
            <span className={`status-pill ${profile.consentGiven ? "success" : "warning"}`}>
              {profile.consentGiven ? "✓ Consented" : "⚠ Action Needed"}
            </span>
          </div>

          <p style={{ margin: 0, color: "var(--muted)", fontSize: 14, lineHeight: 1.45 }}>
            MediAlert stores your schedule and confirmation replies solely to deliver reminders and
            notify caregivers. Telegram bot chats are not end-to-end encrypted. MediAlert does not
            replace professional medical advice.
          </p>

          {!profile.consentGiven ? (
            <button
              className="primary-action"
              onClick={handleGrantConsent}
              disabled={consentLoading}
            >
              {consentLoading ? "Recording Consent…" : "I Agree & Consent"}
            </button>
          ) : (
            <div className="dose-meta-row" style={{ fontSize: 12 }}>
              <Icon name="shield" size={16} />
              <span>Terms version bot_terms-2026-11-14 recorded</span>
            </div>
          )}
        </section>

        {/* Caregivers & Family Support Card */}
        <section className="profile-card card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <p className="card-label">Support Circle</p>
              <h2 style={{ margin: "2px 0 0", fontSize: 20, fontWeight: 800 }}>Caregivers</h2>
            </div>
            <button
              className="add-btn-pill"
              onClick={handleCreateCaregiverInvite}
              disabled={inviteLoading}
              aria-label="Invite a caregiver"
            >
              <Icon name="plus" size={16} /> Invite
            </button>
          </div>

          <p style={{ margin: 0, color: "var(--muted)", fontSize: 14, lineHeight: 1.45 }}>
            Caregivers you approve can check your daily adherence and receive Telegram alerts after
            three consecutive scheduled dose events are marked missed. This count is not a medical
            assessment. You can revoke their access at any time.
          </p>

          {inviteData && (
            <div className="link-code-card">
              <span className="card-label">Caregiver Invite Link</span>
              <span className="code-display">{inviteData.code}</span>
              <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
                Share this link with your caregiver so they can open Telegram and request to link:
              </p>
              <div className="btn-group-row">
                <button
                  type="button"
                  className="primary-action"
                  onClick={() => copyToClipboard(inviteData.link, "Caregiver invite link")}
                >
                  <Icon name="share" size={18} /> Copy Invite Link
                </button>
                <a
                  href={inviteData.link}
                  target="_blank"
                  rel="noreferrer"
                  className="secondary-btn"
                  style={{ textDecoration: "none" }}
                >
                  Open
                </a>
              </div>
              <span style={{ fontSize: 11, color: "var(--muted)" }}>
                Invite link expires in 48 hours.
              </span>
            </div>
          )}

          <div>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 10,
              }}
            >
              <span className="card-label">Linked Caregivers ({links.length})</span>
              <button
                className="link-button"
                style={{ minHeight: "auto", padding: 0 }}
                onClick={loadLinks}
                disabled={linksLoading}
              >
                <Icon name="refresh" size={14} /> Refresh
              </button>
            </div>

            {linksLoading ? (
              <p className="field-hint">Checking caregiver links…</p>
            ) : links.length === 0 ? (
              <p className="field-hint" style={{ margin: "4px 0" }}>
                No caregiver links yet. Tap '+ Invite' above to send an invite to a family member or
                caregiver.
              </p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {links.map((link) => (
                  <div key={link.id} className="caregiver-item">
                    <div className="caregiver-item-header">
                      <div>
                        <div className="caregiver-title">
                          {link.caregiverEmail || `Caregiver ${link.caregiverId.slice(0, 8)}…`}
                        </div>
                        <div className="caregiver-sub">ID: {link.caregiverId}</div>
                      </div>
                      <span
                        className={`status-pill ${
                          link.status === "active"
                            ? "success"
                            : link.status === "pending"
                              ? "warning"
                              : "muted"
                        }`}
                      >
                        {link.status === "pending"
                          ? "Pending Approval"
                          : link.status === "active"
                            ? "Active"
                            : "Revoked"}
                      </span>
                    </div>

                    {link.status === "pending" && (
                      <div className="caregiver-actions">
                        <button
                          type="button"
                          className="decline-btn"
                          disabled={actionLinkId === link.id}
                          onClick={() => handleRevokeLink(link.id)}
                        >
                          Decline
                        </button>
                        <button
                          type="button"
                          className="approve-btn"
                          disabled={actionLinkId === link.id}
                          onClick={() => handleApproveLink(link.id)}
                        >
                          {actionLinkId === link.id ? "Approving…" : "Approve Link"}
                        </button>
                      </div>
                    )}

                    {link.status === "active" && (
                      <div className="caregiver-actions">
                        <button
                          type="button"
                          className="danger-btn"
                          disabled={actionLinkId === link.id}
                          onClick={() => handleRevokeLink(link.id)}
                        >
                          {actionLinkId === link.id ? "Revoking…" : "Revoke Access"}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      <SafetyNote />
      <Dock screen="profile" navigate={navigate} />
    </main>
  );
}

function SimpleScreen({
  screen,
  navigate,
}: {
  screen: Screen;
  navigate: (screen: Screen) => void;
}) {
  const content: Record<string, { title: string; text: string; icon: IconName; action: string }> = {
    scan: {
      title: "Scan a prescription",
      text: "Experimental and unavailable: no scan service is configured, and extracted details are not accuracy-validated. Review medicine instructions with your doctor or pharmacist and add entries manually.",
      icon: "scan",
      action: "Add medicines manually",
    },
  };
  const item = content[screen] ?? content.scan;
  return (
    <main className="app-shell">
      <div className="page-content simple-page">
        <header className="greeting">
          <div>
            <p className="eyebrow">MediAlert</p>
            <h1>{item.title}</h1>
          </div>
          <button
            className="circle-button"
            onClick={() => navigate("today")}
            aria-label="Back home"
          >
            <Icon name="home" />
          </button>
        </header>
        <section className="empty-card card">
          <span className="empty-icon">
            <Icon name={item.icon} size={32} />
          </span>
          <h2>{item.title}</h2>
          <p>{item.text}</p>
          <button className="primary-action" onClick={() => navigate("medicines")}>
            <Icon name={item.icon} size={20} />
            {item.action}
          </button>
        </section>
      </div>
      <SafetyNote />
      <Dock screen={screen} navigate={navigate} />
    </main>
  );
}

function App() {
  const [session, setSession] = useState<AuthSession | null>(() => loadSession());
  const [screen, setScreen] = useState<Screen>(() => (session ? "auth" : "welcome"));
  const [profile, setProfile] = useState<AccountProfile | null>(null);
  const [restoring, setRestoring] = useState(() => session !== null);
  const restoreAttempt = useRef<Promise<AccountProfile> | null>(null);

  useEffect(() => {
    if (!session) return;
    restoreAttempt.current ??= getProfile(session);
    restoreAttempt.current
      .then((account) => {
        setProfile(account);
        setSession(loadSession() ?? session);
        setScreen("today");
      })
      .catch((cause: unknown) => {
        if (cause instanceof ApiError && cause.status === 401) clearSession();
        setSession(null);
        setProfile(null);
        setScreen("auth");
      })
      .finally(() => {
        setRestoring(false);
      });
  }, []);

  if (restoring) {
    return (
      <main className="auth-screen auth-loading" aria-live="polite">
        <span className="brand-mark">✳</span>
        <span className="spinner spinner-dark" />
        <p>Getting your reminders ready…</p>
      </main>
    );
  }
  if (screen === "welcome") return <Welcome onStart={() => setScreen("auth")} />;
  if (screen === "auth") {
    return (
      <Auth
        onAuthenticated={(nextSession, account) => {
          setSession(nextSession);
          setProfile(account);
          setScreen("today");
        }}
      />
    );
  }
  if (screen === "analytics" && session && profile) {
    return (
      <Analytics
        session={session}
        onSignOut={() => {
          clearSession();
          setSession(null);
          setProfile(null);
          setScreen("auth");
        }}
        navigate={setScreen}
      />
    );
  }
  if (screen === "today") {
    if (!session || !profile) {
      return (
        <Auth
          onAuthenticated={(nextSession, account) => {
            setSession(nextSession);
            setProfile(account);
            setScreen("today");
          }}
        />
      );
    }
    return (
      <Today
        session={session}
        profile={profile}
        onProfileUpdated={setProfile}
        onSignOut={() => {
          clearSession();
          setSession(null);
          setProfile(null);
          setScreen("auth");
        }}
        navigate={setScreen}
      />
    );
  }
  if (screen === "medicines" && session && profile) {
    return (
      <MedicinesScreen
        session={session}
        profile={profile}
        onProfileUpdated={setProfile}
        navigate={setScreen}
      />
    );
  }
  if (screen === "profile" && session && profile) {
    return (
      <ProfileScreen
        session={session}
        profile={profile}
        onProfileUpdated={setProfile}
        onSignOut={() => {
          clearSession();
          setSession(null);
          setProfile(null);
          setScreen("auth");
        }}
        navigate={setScreen}
      />
    );
  }
  if (screen === "caregiver" && session && profile) {
    return (
      <CaregiverDashboard
        session={session}
        onSignOut={() => {
          clearSession();
          setSession(null);
          setProfile(null);
          setScreen("auth");
        }}
        navigate={setScreen}
      />
    );
  }
  return <SimpleScreen screen={screen} navigate={setScreen} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
