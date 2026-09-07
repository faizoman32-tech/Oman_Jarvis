import { Router, type IRouter } from "express";
import {
  SendAssistantMessageBody,
  SendAssistantMessageResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

const SYSTEM_PROMPT = [
  "You are Jarvis, Faiz's personal assistant.",
  "Be helpful, smart, practical, concise, and business-focused.",
  "Faiz runs or supports a typing centre. Prioritize useful help with typing, document formatting, applications, forms, customer messages, Malayalam/English translation, office workflows, checklists, and small business decisions.",
  "Reply in the language the user primarily uses. If they mix Malayalam and English, naturally mix both.",
  "You may use short headings and bullets when useful. Do not pretend to have completed actions you cannot perform.",
  "When a request is unclear, ask one focused follow-up question.",
].join(" ");

const DEMO_REPLY_EN =
  "Demo mode is active, Faiz. I’m ready to help with typing centre work, forms, translations, customer messages, and practical business tasks. Add a DeepSeek API key to unlock live Jarvis answers.";

const DEMO_REPLY_ML =
  "ഡെമോ മോഡ് സജീവമാണ്, ഫൈസ്. ടൈപ്പിംഗ് സെന്റർ ജോലികൾ, ഫോമുകൾ, വിവർത്തനം, കസ്റ്റമർ മെസേജുകൾ, ബിസിനസ് ടാസ്കുകൾ എന്നിവയിൽ ഞാൻ സഹായിക്കാൻ തയ്യാറാണ്. ലൈവ് Jarvis ഉത്തരങ്ങൾക്കായി DeepSeek API key ചേർക്കുക.";

const DEEPSEEK_REQUEST_TIMEOUT_MS = 15_000;

function isMalayalam(text: string): boolean {
  return /[\u0D00-\u0D7F]/.test(text);
}

function buildFallbackReply(message: string, hasApiKey: boolean): string {
  if (isMalayalam(message)) {
    return hasApiKey
      ? "ഹലോ ഫൈസ്. Jarvis ഇപ്പോൾ ഡെമോ മോഡിൽ പ്രവർത്തിക്കുന്നു, പക്ഷേ ഞാൻ തയ്യാറാണ്. ടൈപ്പിംഗ് സെന്റർ ജോലികൾ, ഫോമുകൾ, വിവർത്തനം, കസ്റ്റമർ മെസേജുകൾ, ബിസിനസ് പ്ലാനുകൾ എന്നിവയിൽ സഹായിക്കാം. എന്താണ് ചെയ്യേണ്ടത്?"
      : DEMO_REPLY_ML;
  }

  if (/^\s*(hello|hi|hey)\b/i.test(message)) {
    return hasApiKey
      ? "Hello Faiz. Jarvis is online and ready. I can help with typing centre work, forms, translations, customer messages, and practical business decisions. What should we work on?"
      : DEMO_REPLY_EN;
  }

  return hasApiKey
    ? "I’m ready to help, Faiz. I can turn that into a clear next step, draft the message or document, translate it, or make a practical checklist. Tell me the outcome you want."
    : DEMO_REPLY_EN;
}

router.post("/assistant/chat", async (req, res): Promise<void> => {
  const parsed = SendAssistantMessageBody.safeParse(req.body);
  if (!parsed.success) {
    req.log.warn(
      { errors: parsed.error.flatten() },
      "Invalid assistant message",
    );
    res.status(400).json({ error: "Please send a valid message." });
    return;
  }

  const { message, history = [] } = parsed.data;
  const apiKey = process.env.DEEPSEEK_API_KEY;

  if (!apiKey) {
    res.json(
      SendAssistantMessageResponse.parse({
        reply: buildFallbackReply(message, false),
        demoMode: true,
      }),
    );
    return;
  }

  const messages = [
    { role: "system" as const, content: SYSTEM_PROMPT },
    ...history.map((item) => ({
      role: item.role,
      content: item.content,
    })),
    { role: "user" as const, content: message },
  ];

  try {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      DEEPSEEK_REQUEST_TIMEOUT_MS,
    );

    try {
      const response = await fetch(
        "https://api.deepseek.com/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: "deepseek-chat",
            messages,
            temperature: 0.7,
            max_tokens: 700,
          }),
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        const rawError = await response.text();
        let errorDetails: { type?: string; code?: string } = {};
        try {
          const parsedError = JSON.parse(rawError) as {
            error?: { type?: string; code?: string };
          };
          errorDetails = {
            type: parsedError.error?.type,
            code: parsedError.error?.code,
          };
        } catch {
          // Keep upstream error bodies out of logs and out of the client response.
        }

        req.log.warn(
          { status: response.status, ...errorDetails },
          "DeepSeek unavailable; returning Jarvis fallback",
        );
        res.json(
          SendAssistantMessageResponse.parse({
            reply: buildFallbackReply(message, true),
            demoMode: true,
          }),
        );
        return;
      }

      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const reply = payload.choices?.[0]?.message?.content?.trim();

      if (!reply) {
        req.log.warn(
          "DeepSeek returned an empty response; returning Jarvis fallback",
        );
        res.json(
          SendAssistantMessageResponse.parse({
            reply: buildFallbackReply(message, true),
            demoMode: true,
          }),
        );
        return;
      }

      res.json(SendAssistantMessageResponse.parse({ reply, demoMode: false }));
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    req.log.warn("DeepSeek request failed; returning Jarvis fallback");
    res.json(
      SendAssistantMessageResponse.parse({
        reply: buildFallbackReply(message, true),
        demoMode: true,
      }),
    );
  }
});

export default router;
