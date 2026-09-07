import { useEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useSendAssistantMessage } from '@workspace/api-client-react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Headphones,
  Keyboard,
  Mic,
  MicOff,
  Plus,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from 'lucide-react';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import {
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
} from 'wouter';
import './index.css';

type MessageRole = 'user' | 'assistant';
type Language = 'en' | 'ml';

type ChatMessage = {
  id: string;
  role: MessageRole;
  content: string;
  timestamp: string;
};

type AssistantStatus = 'online' | 'thinking' | 'speaking' | 'error';

type RecognitionResult = {
  [index: number]: {
    [index: number]: { transcript: string };
    isFinal?: boolean;
  };
  length: number;
};

type RecognitionEvent = Event & { results: RecognitionResult };
type RecognitionErrorEvent = Event & { error: string };
type RecognitionInstance = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onresult: ((event: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
};
type RecognitionConstructor = new () => RecognitionInstance;
type SpeechWindow = Window & {
  SpeechRecognition?: RecognitionConstructor;
  webkitSpeechRecognition?: RecognitionConstructor;
};

const queryClient = new QueryClient();
const now = () =>
  new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' }).format(
    new Date(),
  );

const welcomeMessage: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Good morning, Faiz. I’m online and ready to keep the typing centre moving. Tell me what needs attention — a document, a customer message, a follow-up, or a quick decision.',
  timestamp: now(),
};

const CONVERSATION_STORAGE_KEY = 'jarvis-assistant-conversation-v1';
const MAX_STORED_MESSAGES = 100;

function loadPersistedMessages(): ChatMessage[] {
  if (typeof window === 'undefined') return [welcomeMessage];

  try {
    const raw = window.localStorage.getItem(CONVERSATION_STORAGE_KEY);
    if (!raw) return [welcomeMessage];

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [welcomeMessage];

    const messages = parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item, index): ChatMessage | null => {
        const role = item.role === 'user' || item.role === 'assistant' ? item.role : null;
        const content = typeof item.content === 'string' ? item.content.trim().slice(0, 4000) : '';
        if (!role || !content) return null;

        return {
          id: typeof item.id === 'string' && item.id ? item.id : `stored-${index}`,
          role,
          content,
          timestamp: typeof item.timestamp === 'string' && item.timestamp ? item.timestamp : now(),
        };
      })
      .filter((item): item is ChatMessage => item !== null)
      .slice(-MAX_STORED_MESSAGES);

    return messages.length > 0 ? messages : [welcomeMessage];
  } catch {
    return [welcomeMessage];
  }
}

function getAssistantErrorMessage(error: unknown): string {
  if (error && typeof error === 'object') {
    const data = (error as { data?: unknown }).data;
    if (data && typeof data === 'object' && typeof (data as { error?: unknown }).error === 'string') {
      return (data as { error: string }).error;
    }
  }

  return 'Jarvis could not reach DeepSeek. Please try again.';
}

const languages: Record<
  Language,
  { label: string; native: string; speech: string }
> = {
  en: { label: 'English', native: 'EN', speech: 'en-IN' },
  ml: { label: 'Malayalam', native: 'മലയാളം', speech: 'ml-IN' },
};

const starterPrompts = [
  { label: 'Today’s priorities', prompt: 'What should I focus on first today?' },
  { label: 'Customer follow-up', prompt: 'Draft a polite follow-up for a pending customer.' },
  { label: 'Malayalam help', prompt: 'ഒരു ഉപഭോക്താവിന് അയക്കാൻ ഒരു ചെറിയ സന്ദേശം തയ്യാറാക്കൂ.' },
];

function AppLogo({ compact = false }: { compact?: boolean }) {
  return (
    <div className={compact ? 'flex items-center gap-2' : 'flex items-center gap-3'}>
      <div className="relative grid size-10 place-items-center rounded-[13px] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[0_8px_22px_hsl(183_91%_45%_/_0.25)]">
        <div className="absolute inset-[7px] rounded-[8px] border border-[hsl(var(--primary-foreground)/0.32)]" />
        <span className="font-serif text-lg font-bold tracking-[-0.1em]">J</span>
        <span className="absolute bottom-[7px] right-[7px] size-1.5 rounded-full bg-[hsl(var(--accent))]" />
      </div>
      <div>
        <p className="font-serif text-[19px] font-bold leading-none tracking-[-0.04em]">
          jarvis
        </p>
        {!compact && (
          <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.19em] text-[hsl(var(--muted-foreground))]">
            personal operations
          </p>
        )}
      </div>
    </div>
  );
}

function StatusDot({ online = true }: { online?: boolean }) {
  return (
    <span className="relative inline-flex size-2.5">
      {online && (
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-[hsl(var(--primary)/0.45)]" />
      )}
      <span
        className={`relative inline-flex size-2.5 rounded-full ${
          online ? 'bg-[hsl(var(--primary))]' : 'bg-[hsl(var(--accent))]'
        }`}
      />
    </span>
  );
}

function MessageBubble({
  message,
  onSpeak,
  onCopy,
}: {
  message: ChatMessage;
  onSpeak: (content: string) => void;
  onCopy: (content: string) => void;
}) {
  const isUser = message.role === 'user';

  return (
    <article
      className={`message-in flex gap-3 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}
      data-testid={`message-${message.id}`}
    >
      <div
        className={`mt-1 grid size-8 shrink-0 place-items-center rounded-[11px] text-[11px] font-bold ${
          isUser
            ? 'bg-[hsl(var(--accent)/0.18)] text-[hsl(var(--accent-foreground))]'
            : 'bg-[hsl(var(--primary)/0.14)] text-[hsl(var(--foreground))]'
        }`}
      >
        {isUser ? 'F' : <Sparkles size={14} strokeWidth={2.4} />}
      </div>
      <div className={`max-w-[86%] ${isUser ? 'items-end' : 'items-start'} flex flex-col`}>
        <div
          className={`rounded-[18px] px-4 py-3 text-[14px] leading-[1.65] shadow-sm ${
            isUser
              ? 'rounded-tr-[5px] bg-[hsl(var(--secondary))] text-[hsl(var(--secondary-foreground))]'
              : 'rounded-tl-[5px] border border-[hsl(var(--border)/0.82)] bg-[hsl(var(--card)/0.9)] text-[hsl(var(--foreground))]'
          }`}
        >
          <p className="whitespace-pre-wrap">{message.content}</p>
        </div>
        <div
          className={`mt-1.5 flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.13em] text-[hsl(var(--muted-foreground))] ${
            isUser ? 'flex-row-reverse' : ''
          }`}
        >
          <span>{message.timestamp}</span>
          {!isUser && (
            <>
              <button
                type="button"
                onClick={() => onSpeak(message.content)}
                className="rounded-md p-1 transition-colors hover:bg-[hsl(var(--muted))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                aria-label="Read message aloud"
                data-testid={`button-speak-${message.id}`}
              >
                <Volume2 size={12} />
              </button>
              <button
                type="button"
                onClick={() => onCopy(message.content)}
                className="rounded-md p-1 transition-colors hover:bg-[hsl(var(--muted))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                aria-label="Copy message"
                data-testid={`button-copy-${message.id}`}
              >
                <Copy size={12} />
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

function ListeningOrb({ onStop }: { onStop: () => void }) {
  return (
    <div className="absolute inset-x-3 bottom-[calc(100%+12px)] flex items-center justify-between rounded-[17px] border border-[hsl(var(--primary)/0.28)] bg-[hsl(var(--card)/0.96)] px-3 py-2.5 shadow-[0_15px_40px_hsl(218_28%_17%_/_0.15)] backdrop-blur-xl">
      <div className="flex items-center gap-2.5">
        <div className="relative grid size-9 place-items-center rounded-full bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--foreground))]">
          <span className="voice-ring absolute inset-0 rounded-full border border-[hsl(var(--primary)/0.6)]" />
          <span className="voice-ring absolute inset-0 rounded-full border border-[hsl(var(--primary)/0.4)]" />
          <Mic size={15} />
        </div>
        <div>
          <p className="text-[12px] font-bold">Listening for you</p>
          <p className="font-mono text-[9px] uppercase tracking-[0.12em] text-[hsl(var(--muted-foreground))]">
            speak naturally · tap to finish
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={onStop}
        className="rounded-full border border-[hsl(var(--border))] p-2 text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
        aria-label="Stop listening"
        data-testid="button-stop-listening"
      >
        <X size={15} />
      </button>
    </div>
  );
}

function Home() {
  const [messages, setMessages] = useState<ChatMessage[]>(loadPersistedMessages);
  const [draft, setDraft] = useState('');
  const [language, setLanguage] = useState<Language>('en');
  const [voiceOutput, setVoiceOutput] = useState(true);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState('');
  const [assistantStatus, setAssistantStatus] = useState<AssistantStatus>('online');
  const lastMessageRef = useRef('');
  const sendingRef = useRef(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<RecognitionInstance | null>(null);
  const voiceBaseDraftRef = useRef('');
  const speechRunRef = useRef(0);
  const sendAssistantMessage = useSendAssistantMessage();

  const speechWindow =
    typeof window !== 'undefined' ? (window as SpeechWindow) : null;
  const SpeechRecognition =
    speechWindow?.SpeechRecognition ?? speechWindow?.webkitSpeechRecognition;
  const recognitionAvailable = Boolean(SpeechRecognition);
  const speechAvailable =
    typeof window !== 'undefined' && 'speechSynthesis' in window;

  const speak = (content: string) => {
    if (!speechAvailable) {
      setAssistantStatus('error');
      setNotice('Speech output is not available in this browser.');
      return;
    }

    const speechRun = speechRunRef.current + 1;
    speechRunRef.current = speechRun;
    setAssistantStatus('speaking');
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(content);
    utterance.lang = languages[language].speech;
    utterance.rate = language === 'ml' ? 0.92 : 0.97;
    utterance.onstart = () => {
      if (speechRun === speechRunRef.current) setAssistantStatus('speaking');
    };
    utterance.onend = () => {
      if (speechRun === speechRunRef.current) setAssistantStatus('online');
    };
    utterance.onerror = () => {
      if (speechRun === speechRunRef.current) {
        setAssistantStatus('error');
        setNotice('Voice output was interrupted. Tap the speaker button to try again.');
      }
    };
    window.speechSynthesis.resume();
    window.speechSynthesis.speak(utterance);
  };

  const stopListening = () => {
    try {
      recognitionRef.current?.stop();
    } catch {
      recognitionRef.current?.abort?.();
    }
    recognitionRef.current = null;
    setListening(false);
  };

  const startListening = () => {
    if (!recognitionAvailable || !SpeechRecognition) {
      setNotice('Voice input is not supported here. You can still type to me.');
      return;
    }
    if (listening) {
      stopListening();
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = languages[language].speech;
    recognition.continuous = false;
    recognition.interimResults = true;
    voiceBaseDraftRef.current = draft.trim();
    recognition.onresult = (event) => {
      let finalTranscript = '';
      let interimTranscript = '';

      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result?.[0]?.transcript?.trim();
        if (!transcript) continue;
        if (result.isFinal) {
          finalTranscript += `${transcript} `;
        } else {
          interimTranscript += `${transcript} `;
        }
      }

      setDraft(
        [voiceBaseDraftRef.current, finalTranscript.trim(), interimTranscript.trim()]
          .filter(Boolean)
          .join(' ')
          .trim(),
      );
    };
    recognition.onerror = (event) => {
      setListening(false);
      recognitionRef.current = null;
      if (event.error !== 'aborted' && event.error !== 'no-speech') {
        setAssistantStatus('error');
        setNotice('I couldn’t catch that. Try again, or type your request.');
      }
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setListening(false);
    };
    recognitionRef.current = recognition;
    setNotice('');
    setAssistantStatus('online');
    setListening(true);
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setAssistantStatus('error');
      setNotice('Voice input could not start. Check microphone permission and try again.');
    }
  };

  const handleSend = (rawMessage: string, appendUser = true) => {
    const message = rawMessage.trim();
    if (!message || sendAssistantMessage.isPending || sendingRef.current) return;

    sendingRef.current = true;
    setNotice('');
    setAssistantStatus('thinking');
    lastMessageRef.current = message;
    const history = messages.slice(-20).map(({ role, content }) => ({ role, content }));
    if (appendUser) {
      setMessages((current) => [
        ...current,
        { id: `user-${Date.now()}`, role: 'user', content: message, timestamp: now() },
      ]);
    }
    setDraft('');
    sendAssistantMessage.mutate(
      { data: { message, history } },
      {
        onSuccess: (response) => {
          sendingRef.current = false;
          const assistantMessage: ChatMessage = {
            id: `assistant-${Date.now()}`,
            role: 'assistant',
            content: response.reply,
            timestamp: now(),
          };
          setMessages((current) => [...current, assistantMessage]);
          if (voiceOutput) speak(response.reply);
          else setAssistantStatus('online');
        },
        onError: (error) => {
          sendingRef.current = false;
          setAssistantStatus('error');
          setNotice(getAssistantErrorMessage(error));
        },
      },
    );
  };

  useEffect(() => {
    try {
      window.localStorage.setItem(
        CONVERSATION_STORAGE_KEY,
        JSON.stringify(messages.slice(-MAX_STORED_MESSAGES)),
      );
    } catch {
      setNotice('Conversation could not be saved on this device.');
    }
  }, [messages]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      speechRunRef.current += 1;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  useEffect(() => {
    composerRef.current?.focus();
  }, []);

  const startNewConversation = () => {
    sendAssistantMessage.reset();
    sendingRef.current = false;
    window.localStorage.removeItem(CONVERSATION_STORAGE_KEY);
    setMessages([{ ...welcomeMessage, id: `welcome-${Date.now()}`, timestamp: now() }]);
    setDraft('');
    setNotice('');
    setAssistantStatus('online');
    speechRunRef.current += 1;
    window.speechSynthesis?.cancel();
    composerRef.current?.focus();
  };

  return (
    <div className="jarvis-shell min-h-[100dvh] text-[hsl(var(--foreground))]">
      <div className="mx-auto flex min-h-[100dvh] max-w-[1500px]">
        <aside className="hidden w-[248px] shrink-0 flex-col border-r border-[hsl(var(--sidebar-border))] bg-[hsl(var(--sidebar))] px-5 py-6 text-[hsl(var(--sidebar-foreground))] md:flex">
          <AppLogo />
          <div className="mt-12">
            <p className="px-2 font-mono text-[9px] uppercase tracking-[0.21em] text-[hsl(var(--sidebar-foreground)/0.45)]">
              console
            </p>
            <div className="mt-3 rounded-[14px] bg-[hsl(var(--sidebar-accent))] px-3 py-3.5">
              <div className="flex items-center gap-2.5">
                <span className="grid size-7 place-items-center rounded-lg bg-[hsl(var(--sidebar-primary)/0.17)] text-[hsl(var(--sidebar-primary))]">
                  <Sparkles size={14} />
                </span>
                <span className="text-[12px] font-semibold">Live assistant</span>
                <StatusDot />
              </div>
              <p className="mt-3 text-[11px] leading-relaxed text-[hsl(var(--sidebar-foreground)/0.53)]">
                Your private command centre for the workday.
              </p>
            </div>
          </div>

          <div className="mt-auto border-t border-[hsl(var(--sidebar-border))] pt-4">
            <div className="flex items-center gap-3 px-2">
              <div className="grid size-9 place-items-center rounded-full bg-[hsl(var(--accent))] font-serif text-sm font-bold text-[hsl(var(--accent-foreground))]">
                F
              </div>
              <div className="min-w-0">
                <p className="truncate text-[12px] font-semibold">Faiz</p>
                <p className="mt-0.5 truncate font-mono text-[9px] uppercase tracking-[0.12em] text-[hsl(var(--sidebar-foreground)/0.45)]">
                  typing centre
                </p>
              </div>
              <ChevronDown className="ml-auto text-[hsl(var(--sidebar-foreground)/0.45)]" size={15} />
            </div>
          </div>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          <header className="flex items-center justify-between border-b border-[hsl(var(--border)/0.76)] bg-[hsl(var(--background)/0.72)] px-4 py-4 backdrop-blur-xl sm:px-7 lg:px-10">
            <div className="flex items-center gap-3 md:hidden">
              <AppLogo compact />
            </div>
            <div className="hidden items-center gap-2 md:flex">
              <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[hsl(var(--muted-foreground))]">
                current channel
              </span>
              <span className="size-1 rounded-full bg-[hsl(var(--primary))]" />
              <span className="text-[12px] font-semibold">Faiz’s workspace</span>
            </div>
            <div className="flex items-center gap-2.5">
              <div className="flex items-center rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--card)/0.68)] p-1">
                {(Object.keys(languages) as Language[]).map((key) => (
                  <button
                    type="button"
                    key={key}
                    onClick={() => setLanguage(key)}
                    className={`rounded-full px-2.5 py-1.5 text-[10px] font-bold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] ${
                      language === key
                        ? 'bg-[hsl(var(--secondary))] text-[hsl(var(--secondary-foreground))] shadow-sm'
                        : 'text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]'
                    }`}
                    aria-label={`Use ${languages[key].label}`}
                    data-testid={`button-language-${key}`}
                  >
                    {languages[key].native}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={startNewConversation}
                className="hidden items-center gap-1.5 rounded-full border border-[hsl(var(--border))] px-3 py-2 text-[10px] font-bold uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] sm:flex"
                data-testid="button-new-conversation"
              >
                <Plus size={13} />
                new chat
              </button>
            </div>
          </header>

          <div className="mx-auto flex w-full max-w-[900px] flex-1 flex-col px-4 sm:px-7 lg:px-10">
            <section className="flex items-end justify-between gap-5 pb-6 pt-8 sm:pb-8 sm:pt-12">
              <div>
                <div className="mb-3 flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.18em] text-[hsl(var(--muted-foreground))]">
                  <StatusDot online={assistantStatus !== 'error'} />
                  <span data-testid="status-assistant">
                    {assistantStatus === 'thinking'
                      ? 'thinking'
                      : assistantStatus === 'speaking'
                        ? 'speaking'
                        : assistantStatus === 'error'
                          ? 'error'
                          : 'online'}
                  </span>
                </div>
                <h1 className="font-serif text-[clamp(2rem,7vw,3.5rem)] font-bold leading-[0.98] tracking-[-0.06em]">
                  What’s on
                  <br />
                  <span className="text-[hsl(var(--primary))]">your plate?</span>
                </h1>
                <p className="mt-4 max-w-[420px] text-[13px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                  Clear the queue, one sharp move at a time. I can work in English or Malayalam.
                </p>
              </div>
              <div className="hidden shrink-0 flex-col items-end gap-2 sm:flex">
                <div className="grid size-14 place-items-center rounded-[18px] border border-[hsl(var(--primary)/0.25)] bg-[hsl(var(--primary)/0.08)] text-[hsl(var(--foreground))]">
                  <Headphones size={20} strokeWidth={1.6} />
                </div>
                <span className="font-mono text-[9px] uppercase tracking-[0.13em] text-[hsl(var(--muted-foreground))]">
                  always on call
                </span>
              </div>
            </section>

            <section className="flex-1 space-y-6 pb-36" aria-label="Assistant conversation">
              {messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  onSpeak={speak}
                  onCopy={(content) => {
                    void navigator.clipboard?.writeText(content);
                    setNotice('Copied to clipboard.');
                  }}
                />
              ))}

              {messages.length === 1 && !sendAssistantMessage.isPending && (
                <div className="message-in ml-11 mt-8">
                  <p className="mb-2 font-mono text-[9px] uppercase tracking-[0.16em] text-[hsl(var(--muted-foreground))]">
                    Try asking
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {starterPrompts.map((item) => (
                      <button
                        type="button"
                        key={item.label}
                        onClick={() => handleSend(item.prompt)}
                        className="rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--card)/0.65)] px-3 py-2 text-left text-[11px] font-semibold transition-all hover:-translate-y-0.5 hover:border-[hsl(var(--primary)/0.55)] hover:bg-[hsl(var(--primary)/0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                        data-testid={`button-starter-${item.label.toLowerCase().replaceAll(' ', '-')}`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {sendAssistantMessage.isPending && (
                <div className="message-in flex gap-3" data-testid="status-thinking">
                  <div className="mt-1 grid size-8 shrink-0 place-items-center rounded-[11px] bg-[hsl(var(--primary)/0.14)]">
                    <Sparkles size={14} />
                  </div>
                  <div className="rounded-[18px] rounded-tl-[5px] border border-[hsl(var(--border)/0.82)] bg-[hsl(var(--card)/0.9)] px-4 py-4">
                    <div className="flex items-center gap-1.5">
                      <span className="thinking-dot size-1.5 rounded-full bg-[hsl(var(--primary))]" />
                      <span className="thinking-dot size-1.5 rounded-full bg-[hsl(var(--primary))]" />
                      <span className="thinking-dot size-1.5 rounded-full bg-[hsl(var(--primary))]" />
                      <span className="ml-1 font-mono text-[9px] uppercase tracking-[0.13em] text-[hsl(var(--muted-foreground))]">
                        thinking
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {sendAssistantMessage.isError && (
                <div className="message-in ml-11 flex max-w-[430px] items-center gap-3 rounded-[15px] border border-[hsl(var(--destructive)/0.25)] bg-[hsl(var(--destructive)/0.07)] px-3.5 py-3 text-[11px]" data-testid="status-error">
                  <p className="flex-1 leading-relaxed">
                    {notice || 'Something interrupted the connection.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      sendAssistantMessage.reset();
                      handleSend(lastMessageRef.current, false);
                    }}
                    className="flex shrink-0 items-center gap-1 rounded-full bg-[hsl(var(--card))] px-2.5 py-1.5 font-bold shadow-sm transition-colors hover:bg-[hsl(var(--muted))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                    data-testid="button-retry-message"
                  >
                    <RotateCcw size={11} />
                    retry
                  </button>
                </div>
              )}
            </section>
          </div>

          <div className="sticky bottom-0 z-10 border-t border-[hsl(var(--border)/0.7)] bg-[hsl(var(--background)/0.78)] px-4 pb-[max(16px,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl sm:px-7 lg:px-10">
            <div className="mx-auto max-w-[900px]">
              {notice && !sendAssistantMessage.isError && (
                <div className="mb-2 flex items-center gap-2 px-1 font-mono text-[9px] uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]" data-testid="status-notice">
                  <Check size={11} className="text-[hsl(var(--primary))]" />
                  {notice}
                </div>
              )}
              <div className="jarvis-card relative rounded-[20px] p-2">
                {listening && <ListeningOrb onStop={stopListening} />}
                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    onClick={startListening}
                    className={`mb-0.5 grid size-10 shrink-0 place-items-center rounded-[14px] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] ${
                      listening
                        ? 'bg-[hsl(var(--accent))] text-[hsl(var(--accent-foreground))] shadow-[0_7px_18px_hsl(9_80%_62%_/_0.25)]'
                        : 'bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--primary)/0.14)] hover:text-[hsl(var(--foreground))]'
                    }`}
                    aria-label={listening ? 'Stop listening' : 'Start voice input'}
                    data-testid="button-mic"
                  >
                    {listening ? <MicOff size={17} /> : <Mic size={17} />}
                  </button>
                  <textarea
                    ref={composerRef}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault();
                        handleSend(draft);
                      }
                    }}
                    placeholder={language === 'ml' ? 'Jarvis-നോട് ചോദിക്കൂ...' : 'Ask Jarvis anything...'}
                    rows={1}
                    className="max-h-28 min-h-10 flex-1 resize-none bg-transparent px-1.5 py-2.5 text-[13px] leading-relaxed outline-none placeholder:text-[hsl(var(--muted-foreground)/0.68)]"
                    data-testid="input-message"
                    aria-label="Message Jarvis"
                  />
                  <button
                    type="button"
                    onClick={() => handleSend(draft)}
                    disabled={!draft.trim() || sendAssistantMessage.isPending}
                    className="mb-0.5 grid size-10 shrink-0 place-items-center rounded-[14px] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[0_7px_18px_hsl(183_91%_45%_/_0.22)] transition-all hover:-translate-y-0.5 hover:shadow-[0_9px_21px_hsl(183_91%_45%_/_0.32)] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                    aria-label="Send message"
                    data-testid="button-send"
                  >
                    <ArrowUp size={18} strokeWidth={2.5} />
                  </button>
                </div>
                <div className="mt-1 flex items-center justify-between border-t border-[hsl(var(--border)/0.55)] px-1.5 pt-2">
                  <div className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">
                    <Keyboard size={11} />
                    <span className="hidden sm:inline">enter to send</span>
                    <span className="sm:hidden">tap send</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setVoiceOutput((current) => !current);
                      if (voiceOutput) window.speechSynthesis?.cancel();
                    }}
                    className="flex items-center gap-1.5 rounded-md px-1.5 py-1 font-mono text-[9px] uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                    aria-label={voiceOutput ? 'Mute voice replies' : 'Enable voice replies'}
                    data-testid="button-voice-output"
                  >
                    {voiceOutput ? <Volume2 size={11} /> : <VolumeX size={11} />}
                    {voiceOutput ? 'voice on' : 'voice off'}
                  </button>
                </div>
              </div>
              <div className="mt-2.5 flex items-center justify-center gap-1.5 font-mono text-[8px] uppercase tracking-[0.16em] text-[hsl(var(--muted-foreground)/0.7)]">
                <Wifi size={10} />
                private workspace · {recognitionAvailable ? 'voice ready' : 'text ready'}
              </div>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route component={NotFound} />
    </Switch>
  );
}

function RoutedErrorBoundary({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <RoutedErrorBoundary>
            <Router />
          </RoutedErrorBoundary>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;