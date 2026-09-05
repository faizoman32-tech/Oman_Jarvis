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
  "Demo mode is active, Faiz. I’m ready to help with typing centre work, forms, translations, customer messages, and practical business tasks. Add an OpenAI API key to unlock live Jarvis answers.";

const DEMO_REPLY_ML =
  "ഡെമോ മോഡ് സജീവമാണ്, ഫൈസ്. ടൈപ്പിംഗ് സെന്റർ ജോലികൾ, ഫോമുകൾ, വിവർത്തനം, കസ്റ്റമർ മെസേജുകൾ, ബിസിനസ് ടാസ്കുകൾ എന്നിവയിൽ ഞാൻ സഹായിക്കാൻ തയ്യാറാണ്. ലൈവ് Jarvis ഉത്തരങ്ങൾക്കായി OpenAI API key ചേർക്കുക.";

function isMalayalam(text: string): boolean {
  return /[\u0D00-\u0D7F]/.test(text);
}

router.post("/assistant/chat", async (req, res): Promise<void> => {
  const parsed = SendAssistantMessageBody.safeParse(req.body);
  if (!parsed.success) {
    req.log.warn({ errors: parsed.error.flatten() }, "Invalid assistant message");
    res.status(400).json({ error: "Please send a valid message." });
    return;
  }

  const { message, history = [] } = parsed.data;
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    res.json(
      SendAssistantMessageResponse.parse({
        reply: isMalayalam(message) ? DEMO_REPLY_ML : DEMO_REPLY_EN,
        demoMode: true,
      }),
    );
    return;
  }

  const openAiMessages = [
    { role: "system" as const, content: SYSTEM_PROMPT },
    ...history.map((item) => ({
      role: item.role,
      content: item.content,
    })),
    { role: "user" as const, content: message },
  ];

  try {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: openAiMessages,
        temperature: 0.7,
        max_tokens: 700,
      }),
    });

    if (!response.ok) {
      req.log.error(
        { status: response.status },
        "OpenAI assistant request failed",
      );
      res
        .status(502)
        .json({ error: "Jarvis is temporarily unavailable. Please try again." });
      return;
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const reply = payload.choices?.[0]?.message?.content?.trim();

    if (!reply) {
      req.log.error("OpenAI returned an empty assistant response");
      res
        .status(502)
        .json({ error: "Jarvis returned an empty response. Please try again." });
      return;
    }

    res.json(SendAssistantMessageResponse.parse({ reply, demoMode: false }));
  } catch (error) {
    req.log.error({ err: error }, "OpenAI assistant request threw an error");
    res
      .status(502)
      .json({ error: "Jarvis is temporarily unavailable. Please try again." });
  }
});

export default router;