export interface AuthSession {
  accessToken: string;
  refreshToken: string;
}

export interface AccountProfile {
  id: string;
  email: string;
  role: string;
  timezone: string;
  telegramLinked: boolean;
  consentGiven: boolean;
}

export interface Medicine {
  id: string;
  name: string;
  dosage: string | null;
  notes: string | null;
  schedules?: MedicineSchedule[];
}

export interface MedicineSchedule {
  id: string;
  medicineId: string;
  timesLocal: string[];
  frequency: string;
  startsOn: string;
  endsOn: string | null;
}

export interface CaregiverLink {
  id: string;
  caregiverId: string;
  caregiverEmail?: string | null;
  status: "pending" | "active" | "revoked";
}

export interface LinkCodeResponse {
  code: string;
  link: string;
  expiresAt: string;
}

export interface DoseEvent {
  id: string;
  medicineId: string;
  medicineName: string;
  dosage: string | null;
  scheduledAt: string;
  status: "scheduled" | "reminded" | "taken" | "skipped" | "missed";
  resolvedAt: string | null;
}

export interface TodayDosesResponse {
  date: string;
  doses: DoseEvent[];
}

export interface CaregiverPatient {
  id: string;
  email: string | null;
  name: string | null;
  linkId: string;
  status: string;
}

export interface CaregiverDayBreakdown {
  date: string;
  total: number;
  taken: number;
  skipped: number;
  missed: number;
  pending: number;
  percentage: number;
}

export interface CaregiverOpenAlert {
  id: string;
  medicineId: string;
  medicineName: string;
  kind: string;
  openedAt: string;
  notifiedAt: string | null;
}

export interface WeeklyAdherence {
  percentage: number;
  total: number;
  taken: number;
  skipped: number;
  missed: number;
  pending: number;
  days: CaregiverDayBreakdown[];
}

export interface CaregiverPatientSummary {
  patient: {
    id: string;
    email: string | null;
    name: string | null;
    timezone: string;
  };
  date: string;
  todayDoses: DoseEvent[];
  weeklyAdherence: WeeklyAdherence;
  activeMedicines: Medicine[];
  openAlerts: CaregiverOpenAlert[];
}

interface ApiErrorBody {
  error?: string;
}

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");
const SESSION_KEY = "medialert.session";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

async function readError(response: Response): Promise<ApiError> {
  let body: ApiErrorBody = {};
  try {
    body = (await response.json()) as ApiErrorBody;
  } catch {
    // The server may return an empty or non-JSON error response.
  }
  return new ApiError(body.error ?? "request_failed", response.status, body.error);
}

async function send<T>(path: string, body: unknown, accessToken?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError("network_error", 0);
  }
  if (!response.ok) throw await readError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function loadSession(): AuthSession | null {
  try {
    const value = sessionStorage.getItem(SESSION_KEY);
    if (!value) return null;
    const session = JSON.parse(value) as Partial<AuthSession> | null;
    if (session?.accessToken && session.refreshToken) {
      return { accessToken: session.accessToken, refreshToken: session.refreshToken };
    }
  } catch {
    // Storage can be disabled or contain stale data; start at sign-in in that case.
  }
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Ignore blocked browser storage. Sign-in still works for the current page.
  }
  return null;
}

export function saveSession(session: AuthSession): void {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Continue in memory when browser storage is unavailable.
  }
}

export function clearSession(): void {
  sessionStorage.removeItem(SESSION_KEY);
}

export async function registerAccount(
  email: string,
  password: string,
  timezone: string,
): Promise<AuthSession> {
  const session = await send<AuthSession>("/auth/register", { email, password, timezone });
  saveSession(session);
  return session;
}

export async function signIn(email: string, password: string): Promise<AuthSession> {
  const session = await send<AuthSession>("/auth/login", { email, password });
  saveSession(session);
  return session;
}

async function refresh(session: AuthSession): Promise<AuthSession> {
  const next = await send<AuthSession>("/auth/refresh", { refreshToken: session.refreshToken });
  saveSession(next);
  return next;
}

export async function requestWithAuth<T>(
  session: AuthSession,
  path: string,
  options: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown } = {},
): Promise<T> {
  const method = options.method ?? (options.body ? "POST" : "GET");
  const doFetch = async (token: string) => {
    return fetch(apiUrl(path), {
      method,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${token}`,
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  };

  let response: Response;
  try {
    response = await doFetch(session.accessToken);
  } catch {
    throw new ApiError("network_error", 0);
  }

  if (response.status === 401) {
    try {
      const nextSession = await refresh(session);
      response = await doFetch(nextSession.accessToken);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) clearSession();
      throw err;
    }
  }

  if (!response.ok) throw await readError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function getProfile(session: AuthSession): Promise<AccountProfile> {
  return requestWithAuth<AccountProfile>(session, "/me");
}

export async function getMedicines(session: AuthSession): Promise<Medicine[]> {
  const res = await requestWithAuth<{ medicines: Medicine[] }>(session, "/medicines");
  return res.medicines;
}

export async function createMedicine(
  session: AuthSession,
  data: { name: string; dosage?: string; notes?: string },
): Promise<Medicine> {
  return requestWithAuth<Medicine>(session, "/medicines", { body: data });
}

export async function deleteMedicine(session: AuthSession, medicineId: string): Promise<void> {
  return requestWithAuth<void>(session, `/medicines/${medicineId}`, { method: "DELETE" });
}

export async function getSchedules(
  session: AuthSession,
  medicineId: string,
): Promise<MedicineSchedule[]> {
  const res = await requestWithAuth<{ schedules: MedicineSchedule[] }>(
    session,
    `/medicines/${medicineId}/schedules`,
  );
  return res.schedules;
}

export async function createSchedule(
  session: AuthSession,
  medicineId: string,
  data: { timesLocal: string[]; frequency: "daily"; startsOn: string; endsOn?: string },
): Promise<MedicineSchedule> {
  return requestWithAuth<MedicineSchedule>(session, `/medicines/${medicineId}/schedules`, {
    body: data,
  });
}

export async function updateSchedule(
  session: AuthSession,
  medicineId: string,
  scheduleId: string,
  data: { timesLocal: string[]; frequency: "daily"; startsOn: string; endsOn?: string },
): Promise<MedicineSchedule> {
  return requestWithAuth<MedicineSchedule>(
    session,
    `/medicines/${medicineId}/schedules/${scheduleId}`,
    { method: "PUT", body: data },
  );
}

export async function getCaregiverLinks(session: AuthSession): Promise<CaregiverLink[]> {
  const res = await requestWithAuth<{ links: CaregiverLink[] }>(session, "/caregiver-links");
  return res.links;
}

export async function createCaregiverInvite(session: AuthSession): Promise<LinkCodeResponse> {
  return requestWithAuth<LinkCodeResponse>(session, "/caregiver-invites", { method: "POST" });
}

export async function approveCaregiverLink(
  session: AuthSession,
  linkId: string,
): Promise<CaregiverLink> {
  return requestWithAuth<CaregiverLink>(session, `/caregiver-links/${linkId}/approve`, {
    method: "POST",
  });
}

export async function revokeCaregiverLink(
  session: AuthSession,
  linkId: string,
): Promise<CaregiverLink> {
  return requestWithAuth<CaregiverLink>(session, `/caregiver-links/${linkId}/revoke`, {
    method: "POST",
  });
}

export async function createTelegramLinkCode(session: AuthSession): Promise<LinkCodeResponse> {
  return requestWithAuth<LinkCodeResponse>(session, "/telegram/link-codes", { method: "POST" });
}

export async function recordConsent(session: AuthSession): Promise<{ consentGiven: boolean }> {
  return requestWithAuth<{ consentGiven: boolean }>(session, "/me/consent", { method: "POST" });
}

export async function getTodayDoses(session: AuthSession): Promise<TodayDosesResponse> {
  return requestWithAuth<TodayDosesResponse>(session, "/doses/today");
}

export async function resolveDose(
  session: AuthSession,
  doseId: string,
  status: "taken" | "skipped",
): Promise<{ id: string; status: string }> {
  return requestWithAuth<{ id: string; status: string }>(session, `/doses/${doseId}/resolve`, {
    body: { status },
  });
}

export async function getCaregiverPatients(session: AuthSession): Promise<CaregiverPatient[]> {
  const res = await requestWithAuth<{ patients: CaregiverPatient[] }>(
    session,
    "/caregiver/patients",
  );
  return res.patients;
}

export async function getCaregiverPatientSummary(
  session: AuthSession,
  patientId: string,
): Promise<CaregiverPatientSummary> {
  return requestWithAuth<CaregiverPatientSummary>(
    session,
    `/caregiver/patients/${patientId}/summary`,
  );
}

export async function getDoseAnalytics(session: AuthSession): Promise<WeeklyAdherence> {
  return requestWithAuth<WeeklyAdherence>(session, "/doses/analytics");
}
