export interface Config {
  databaseUrl: string;
  jwtSecret: string;
  telegramBotToken: string;
  telegramWebhookSecret: string;
  telegramBotUsername: string;
  loginRateLimitPerMinute: number;
  prescriptionScanRateLimitPerMinute: number;
  qstashEndpointUrl: string;
  qstashCurrentSigningKey: string;
  qstashNextSigningKey: string;
  corsOrigin?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`Missing required environment variable ${name}`);
    return value;
  };

  const jwtSecret = required("JWT_SECRET");
  if (jwtSecret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters");

  const qstashEndpointUrl = env.QSTASH_ENDPOINT_URL?.trim() ?? "";
  const qstashCurrentSigningKey = env.QSTASH_CURRENT_SIGNING_KEY?.trim() ?? "";
  const qstashNextSigningKey = env.QSTASH_NEXT_SIGNING_KEY?.trim() ?? "";
  const prescriptionScanRateLimitPerMinute = Number(
    env.PRESCRIPTION_SCAN_RATE_LIMIT_PER_MINUTE ?? 5,
  );
  if (
    !Number.isSafeInteger(prescriptionScanRateLimitPerMinute) ||
    prescriptionScanRateLimitPerMinute < 1
  ) {
    throw new Error("PRESCRIPTION_SCAN_RATE_LIMIT_PER_MINUTE must be a positive integer");
  }
  const hasQStashSetting = Boolean(
    qstashEndpointUrl || qstashCurrentSigningKey || qstashNextSigningKey,
  );
  if (hasQStashSetting) {
    if (!qstashEndpointUrl || !qstashCurrentSigningKey || !qstashNextSigningKey) {
      throw new Error(
        "QSTASH_ENDPOINT_URL, QSTASH_CURRENT_SIGNING_KEY, and QSTASH_NEXT_SIGNING_KEY must be configured together",
      );
    }
    let endpoint: URL;
    try {
      endpoint = new URL(qstashEndpointUrl);
    } catch {
      throw new Error("QSTASH_ENDPOINT_URL must be a valid HTTPS URL");
    }
    if (
      endpoint.protocol !== "https:" ||
      endpoint.username ||
      endpoint.password ||
      endpoint.pathname !== "/api/process-reminders" ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error(
        "QSTASH_ENDPOINT_URL must be the HTTPS /api/process-reminders URL without query parameters",
      );
    }
  }

  return {
    databaseUrl: required("DATABASE_URL"),
    jwtSecret,
    telegramBotToken: env.TELEGRAM_BOT_TOKEN ?? "",
    telegramWebhookSecret: env.TELEGRAM_WEBHOOK_SECRET ?? "",
    telegramBotUsername: env.TELEGRAM_BOT_USERNAME ?? "MediAlert00BOT",
    loginRateLimitPerMinute: Number(env.LOGIN_RATE_LIMIT_PER_MINUTE ?? 10),
    prescriptionScanRateLimitPerMinute,
    qstashEndpointUrl,
    qstashCurrentSigningKey,
    qstashNextSigningKey,
    corsOrigin: env.CORS_ORIGIN?.trim() ?? "",
  };
}
