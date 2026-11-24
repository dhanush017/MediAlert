export interface InlineButton {
  text: string;
  callback_data: string;
}

export interface TelegramClient {
  sendMessage(chatId: number, text: string, buttons?: InlineButton[]): Promise<void>;
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void>;
}

/** Calls the Telegram Bot API. Message text is never logged. */
export function createTelegramClient(token: string): TelegramClient {
  async function call(method: string, body: Record<string, unknown>): Promise<void> {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Telegram ${method} failed with HTTP ${res.status}`);
  }

  return {
    sendMessage(chatId, text, buttons) {
      return call("sendMessage", {
        chat_id: chatId,
        text,
        ...(buttons ? { reply_markup: { inline_keyboard: [buttons.map((b) => ({ ...b }))] } } : {}),
      });
    },
    answerCallbackQuery(callbackQueryId, text) {
      return call("answerCallbackQuery", {
        callback_query_id: callbackQueryId,
        ...(text ? { text } : {}),
      });
    },
  };
}

/** Records sent messages in memory. Used by tests. */
export class FakeTelegramClient implements TelegramClient {
  readonly sent: { chatId: number; text: string; buttons?: InlineButton[] }[] = [];
  readonly answered: { callbackQueryId: string; text?: string }[] = [];

  async sendMessage(chatId: number, text: string, buttons?: InlineButton[]): Promise<void> {
    this.sent.push({ chatId, text, buttons });
  }

  async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    this.answered.push({ callbackQueryId, text });
  }
}
