import { WorkspacePanel } from "@/components/workspace-panel";
import { useEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import {
  useClearMemories,
  approveAssistantAction,
  useCreateMemory,
  useDeleteMemory,
  useListMemories,
  useArchiveMemory,
  rejectAssistantAction,
  useUpdateMemory,
  type MemoryResponse,
} from '@workspace/api-client-react';
import {
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  Copy,
  Edit3,
  Headphones,
  Keyboard,
  Mic,
  MicOff,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from 'lucide-react';
import { customFetch } from '../../../lib/api-client-react/src/custom-fetch';
import { ErrorBoundary } from '@/components/error-boundary';
import { fileToBase64, RecordsSection, type RecordSection } from '@/components/memory-records';
import { BylawsPanel } from '@/components/bylaws-panel';
import { IntegrationsPanel } from '@/components/integrations-panel';
import { BrowserPanel } from '@/components/browser-panel';
import { Globe } from 'lucide-react';
import { HudCore } from '@/components/hud-core';
import { useTwoStepConfirm } from '@/lib/two-step-confirm';
import { Archive, ArchiveRestore, FileText, Loader2, Menu, Paperclip, Plug } from 'lucide-react';
import {
  describeStep,
  streamAgentChat,
  timeLeft,
  upsertStep,
  type RunStep,
  type StreamApproval,
} from '@/lib/agent-stream';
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

function renderAssistantMessage(content: string): React.ReactNode[] {
  const screenshotPattern = /!\[([^\]]{0,120})\]\((\/api\/browser\/sessions\/[0-9a-f-]{36}\/screenshot)\)/gi;
  const rendered: React.ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = screenshotPattern.exec(content)) !== null) {
    if (match.index > cursor) rendered.push(<span key={`text-${cursor}`}>{content.slice(cursor, match.index)}</span>);
    rendered.push(
      <img
        key={`screenshot-${match.index}`}
        src={match[2]}
        alt={match[1] || 'Jarvis browser screenshot'}
        className="my-2 max-h-[70vh] max-w-full rounded-xl border border-[hsl(var(--border))] object-contain"
        loading="lazy"
        referrerPolicy="no-referrer"
      />,
    );
    cursor = screenshotPattern.lastIndex;
  }
  if (cursor < content.length || rendered.length === 0) rendered.push(<span key={`text-${cursor}`}>{content.slice(cursor)}</span>);
  return rendered;
}

type ConversationSummary = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};

type ConversationDetail = {
  conversation: ConversationSummary;
  messages: Array<{
    id: string;
    role: MessageRole;
    content: string;
    createdAt: string;
  }>;
};

type LegacyMigrationProgress = {
  conversationId: string;
  nextMessageIndex: number;
};

type AssistantStatus = 'online' | 'thinking' | 'speaking' | 'error';
type PendingApproval = { id: string; toolName: string; title: string; summary: string; expiresAt: string; conversationId?: string; runId?: string };
type ConversationRun = { id: string; status: string; pendingApproval?: StreamApproval };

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
const pagesPreview = import.meta.env.VITE_JARVIS_PAGES === '1';
const now = () =>
  new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' }).format(
    new Date(),
  );

const CONVERSATIONS_API = '/api/conversations';
const MESSAGES_API = (conversationId: string) => `/api/conversations/${conversationId}/messages`;

export const welcomeMessage: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Hello, Oman. I’m online and ready to help you think, plan, create, and get things done. Tell me what needs attention — a decision, a message, a project, or a quick question.',
  timestamp: now(),
};

const CONVERSATION_STORAGE_KEY = 'jarvis-assistant-conversation-v1';
const ACTIVE_CONVERSATION_STORAGE_KEY = 'jarvis-assistant-active-conversation-v1';
const LANGUAGE_STORAGE_KEY = 'jarvis-assistant-language-v1';
const CONVERSATION_MIGRATION_STORAGE_KEY = 'jarvis-assistant-conversation-migration-v1';
const MAX_STORED_MESSAGES = 100;

function getLegacyMigrationProgress(): LegacyMigrationProgress | null {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(CONVERSATION_MIGRATION_STORAGE_KEY);
  if (!raw || raw === 'complete') return null;

  try {
    const value: unknown = JSON.parse(raw);
    if (
      value &&
      typeof value === 'object' &&
      typeof (value as { conversationId?: unknown }).conversationId === 'string' &&
      typeof (value as { nextMessageIndex?: unknown }).nextMessageIndex === 'number' &&
      Number.isInteger((value as { nextMessageIndex: number }).nextMessageIndex) &&
      (value as { nextMessageIndex: number }).nextMessageIndex >= 0
    ) {
      return value as LegacyMigrationProgress;
    }
  } catch {
    // A malformed legacy marker is treated as an unfinished migration.
  }
  return null;
}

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

  return 'Jarvis could not complete that request. Please try again.';
}

const languages: Record<
  Language,
  { label: string; native: string; speech: string }
> = {
  en: { label: 'English', native: 'EN', speech: 'en-IN' },
  ml: { label: 'Malayalam', native: 'മലയാളം', speech: 'ml-IN' },
};

function findSuitableVoice(
  voices: SpeechSynthesisVoice[],
  language: Language,
): SpeechSynthesisVoice | undefined {
  const preferredLanguage = languages[language].speech.toLocaleLowerCase();
  const languagePrefix = `${language}-`;

  return (
    voices.find((voice) => voice.lang.toLocaleLowerCase() === preferredLanguage) ??
    voices.find((voice) =>
      voice.lang.toLocaleLowerCase().startsWith(languagePrefix),
    )
  );
}

function recognitionErrorMessage(error: string): {
  message: string;
  isExpected: boolean;
} {
  switch (error) {
    case 'not-allowed':
      return {
        message: 'Microphone is blocked. Click the lock icon in the address bar, allow the microphone, and try again. (Inside the Claude app the microphone is always blocked: open http://localhost:5000 in Chrome or Edge.)',
        isExpected: false,
      };
    case 'service-not-allowed':
      return { message: 'Voice input is not available in this browser. Open http://localhost:5000 in Chrome or Edge.', isExpected: false };
    case 'audio-capture':
      return { message: 'No microphone was found, or another app is using it. Check your microphone in Windows sound settings.', isExpected: false };
    case 'network':
      return { message: 'Speech recognition needs a network connection. Check your connection and try again.', isExpected: false };
    case 'no-speech':
      return { message: 'No speech was detected. Try again.', isExpected: true };
    case 'aborted':
      return { message: 'Listening stopped.', isExpected: true };
    default:
      return { message: 'Voice input could not continue. Try again, or type your request.', isExpected: false };
  }
}

const starterPrompts = [
  { label: 'Today’s priorities', prompt: 'What should I focus on first today?' },
  { label: 'Follow-up message', prompt: 'Draft a polite follow-up for something still pending.' },
  { label: 'Malayalam help', prompt: 'ഒരു ഉപഭോക്താവിന് അയക്കാൻ ഒരു ചെറിയ സന്ദേശം തയ്യാറാക്കൂ.' },
];

const memoryCategories = [
  'Personal',
  'Preference',
  'Goal',
  'Project',
  'Work',
  'Business',
  'Learning',
  'Workflow',
  'Important fact',
  'Other',
];

type MemoryDraft = {
  id?: string;
  content: string;
  category: string;
  projectContext: string;
  importance: number;
};

function AppLogo({ compact = false }: { compact?: boolean }) {
  return (
    <div className={compact ? 'flex items-center gap-2' : 'flex items-center gap-3'}>
      <div className="relative grid size-10 place-items-center rounded-full border border-[hsl(var(--primary)/0.7)] bg-[hsl(var(--primary)/0.1)] text-[hsl(var(--primary))] shadow-[0_0_18px_hsl(188_100%_55%_/_0.45),inset_0_0_12px_hsl(188_100%_55%_/_0.35)]">
        <div className="hud-spin-reverse absolute inset-[3px] rounded-full border border-dashed border-[hsl(var(--primary)/0.55)]" />
        <span className="hud-glow-text font-serif text-[15px] font-bold">J</span>
        <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-[hsl(var(--accent))] shadow-[0_0_8px_hsl(42_100%_58%)]" />
      </div>
      <div>
        <p className={`hud-title font-serif text-[18px] font-bold uppercase leading-none tracking-[0.18em] ${compact ? 'hidden sm:block' : ''}`}>
          Jarvis
        </p>
        {!compact && (
          <p className="mt-1.5 font-mono text-[9px] uppercase tracking-[0.24em] text-[hsl(var(--muted-foreground))]">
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
        className={`mt-1 grid size-8 shrink-0 place-items-center rounded-full border font-serif text-[11px] font-bold ${
          isUser
            ? 'border-[hsl(var(--accent)/0.5)] bg-[hsl(var(--accent)/0.12)] text-[hsl(var(--accent))] shadow-[0_0_12px_hsl(42_100%_58%_/_0.25)]'
            : 'border-[hsl(var(--primary)/0.5)] bg-[hsl(var(--primary)/0.12)] text-[hsl(var(--primary))] shadow-[0_0_12px_hsl(188_100%_55%_/_0.3)]'
        }`}
      >
        {isUser ? 'O' : <Sparkles size={14} strokeWidth={2.4} />}
      </div>
      <div className={`max-w-[86%] ${isUser ? 'items-end' : 'items-start'} flex flex-col`}>
        <div
          className={`rounded-[18px] px-4 py-3 text-[14px] leading-[1.65] shadow-sm ${
            isUser
              ? 'hud-bubble-user rounded-tr-[4px]'
              : 'hud-bubble-assistant rounded-tl-[4px] text-[hsl(var(--foreground))]'
          }`}
        >
          <div className="whitespace-pre-wrap">{isUser ? message.content : renderAssistantMessage(message.content)}</div>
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

function MemoryPanel({
  onClose,
  onNotice,
}: {
  onClose: () => void;
  onNotice: (message: string) => void;
}) {
  const queryClient = useQueryClient();
  const { armed, confirm: confirmStep } = useTwoStepConfirm();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [draft, setDraft] = useState<MemoryDraft | null>(null);
  const [section, setSection] = useState<'facts' | RecordSection>('facts');
  const [showArchived, setShowArchived] = useState(false);
  const memoryQuery = useListMemories({
    query: search.trim() || undefined,
    category: category === 'all' ? undefined : category,
    ...(showArchived ? { includeArchived: true } : {}),
  });
  const archiveMemory = useArchiveMemory();
  const createMemory = useCreateMemory();
  const updateMemory = useUpdateMemory();
  const deleteMemory = useDeleteMemory();
  const clearMemories = useClearMemories();
  const memories = memoryQuery.data ?? [];
  const categories = Array.from(
    new Set([...memoryCategories, ...memories.map((memory) => memory.category)]),
  );
  const mutationPending =
    archiveMemory.isPending ||
    createMemory.isPending ||
    updateMemory.isPending ||
    deleteMemory.isPending ||
    clearMemories.isPending;

  const refreshMemories = () => {
    void queryClient.invalidateQueries({ queryKey: ['/api/memory'] });
  };

  const toggleArchived = (memory: MemoryResponse) => {
    if (mutationPending) return;
    archiveMemory.mutate(
      { id: memory.id, data: { archived: !memory.archivedAt } },
      {
        onSuccess: () => {
          refreshMemories();
          onNotice(memory.archivedAt ? 'Memory restored.' : 'Memory archived. Jarvis will no longer use it in answers.');
        },
      },
    );
  };

  const startCreate = () => {
    setDraft({
      content: '',
      category: 'Other',
      projectContext: '',
      importance: 3,
    });
  };

  const startEdit = (memory: MemoryResponse) => {
    setDraft({
      id: memory.id,
      content: memory.content,
      category: memory.category,
      projectContext: memory.projectContext ?? '',
      importance: memory.importance,
    });
  };

  const saveDraft = () => {
    if (!draft?.content.trim() || !draft.category.trim() || mutationPending) return;

    const data = {
      content: draft.content.trim(),
      category: draft.category.trim(),
      projectContext: draft.projectContext.trim() || null,
      importance: draft.importance,
    };

    if (draft.id) {
      updateMemory.mutate(
        { id: draft.id, data },
        {
          onSuccess: () => {
            setDraft(null);
            refreshMemories();
            onNotice('Memory updated.');
          },
        },
      );
    } else {
      createMemory.mutate(
        { data },
        {
          onSuccess: () => {
            setDraft(null);
            refreshMemories();
            onNotice('Memory saved.');
          },
        },
      );
    }
  };

  const removeMemory = (memory: MemoryResponse) => {
    if (mutationPending) return;
    // First click arms the button ("Delete?"), the second click removes.
    confirmStep(`memory-${memory.id}`, () =>
      deleteMemory.mutate(
        { id: memory.id },
        {
          onSuccess: () => {
            refreshMemories();
            onNotice('Memory removed.');
          },
        },
      ),
    );
  };

  const clearAll = () => {
    if (mutationPending || memories.length === 0) return;
    confirmStep('clear-all', () =>
      clearMemories.mutate(undefined, {
        onSuccess: () => {
          setDraft(null);
          refreshMemories();
          onNotice('All memories cleared.');
        },
      }),
    );
  };

  const mutationError =
    createMemory.error ||
    updateMemory.error ||
    deleteMemory.error ||
    clearMemories.error;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-[hsl(218_28%_8%/0.5)] backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      role="presentation"
    >
      <section
        className="flex h-full w-full max-w-[520px] flex-col border-l border-[hsl(var(--border)/0.8)] bg-[hsl(var(--background))] shadow-[-20px_0_60px_hsl(218_28%_8%_/_0.2)]"
        aria-label="Long-term memory"
        data-testid="panel-memory"
      >
        <header className="flex items-start justify-between border-b border-[hsl(var(--border)/0.75)] px-5 py-5 sm:px-7">
          <div>
            <div className="mb-2 flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.18em] text-[hsl(var(--muted-foreground))]">
              <Brain size={12} className="text-[hsl(var(--primary))]" />
              long-term memory
            </div>
            <h2 className="font-serif text-2xl font-bold tracking-[-0.04em]">
              What Jarvis keeps in mind
            </h2>
            <p className="mt-1.5 max-w-[380px] text-[12px] leading-relaxed text-[hsl(var(--muted-foreground))]">
              Facts, tasks, companies, employees, applications and documents Jarvis can recall. Every change keeps its history.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-2 text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]"
            aria-label="Close memory panel"
            data-testid="button-close-memory"
          >
            <X size={17} />
          </button>
        </header>

        <nav className="flex gap-1 overflow-x-auto border-b border-[hsl(var(--border)/0.55)] px-5 py-2 sm:px-7" aria-label="Memory sections">
          {(['facts', 'tasks', 'companies', 'employees', 'applications', 'documents'] as const).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setSection(item)}
              className={`shrink-0 rounded-full px-2.5 py-1 font-mono text-[9px] uppercase tracking-[0.1em] transition-colors ${
                section === item
                  ? 'bg-[hsl(var(--secondary))] text-[hsl(var(--secondary-foreground))]'
                  : 'text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))]'
              }`}
              aria-pressed={section === item}
              data-testid={`tab-memory-${item}`}
            >
              {item}
            </button>
          ))}
        </nav>

        {section !== 'facts' ? (
          <RecordsSection section={section} onNotice={onNotice} />
        ) : (
        <>
        <div className="flex items-center gap-2 border-b border-[hsl(var(--border)/0.55)] px-5 py-3 sm:px-7">
          <div className="relative flex-1">
            <Search
              size={13}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[hsl(var(--muted-foreground))]"
            />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search memories..."
              className="h-9 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card)/0.55)] pl-8 pr-3 text-[12px] outline-none transition-colors placeholder:text-[hsl(var(--muted-foreground)/0.7)] focus:border-[hsl(var(--primary)/0.65)]"
              aria-label="Search memories"
              data-testid="input-memory-search"
            />
          </div>
          <select
            value={category}
            onChange={(event) => setCategory(event.target.value)}
            className="h-9 max-w-[130px] rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card)/0.55)] px-2 text-[11px] outline-none focus:border-[hsl(var(--primary)/0.65)]"
            aria-label="Filter memories by category"
            data-testid="select-memory-category"
          >
            <option value="all">all categories</option>
            {categories.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between px-5 py-3 sm:px-7">
          <span className="flex items-center gap-3 font-mono text-[9px] uppercase tracking-[0.13em] text-[hsl(var(--muted-foreground))]">
            {memoryQuery.isPending ? 'loading' : `${memories.length} saved`}
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(event) => setShowArchived(event.target.checked)}
                data-testid="checkbox-memory-archived"
              />
              archived
            </label>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={clearAll}
              disabled={mutationPending || memories.length === 0}
              className="rounded-full px-2.5 py-1.5 text-[10px] font-bold text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--destructive)/0.08)] hover:text-[hsl(var(--destructive))] disabled:cursor-not-allowed disabled:opacity-40"
              data-testid="button-clear-memories"
            >
              {armed === 'clear-all' ? <span className="text-[hsl(var(--destructive))]">sure? clear all</span> : 'clear all'}
            </button>
            <button
              type="button"
              onClick={startCreate}
              disabled={mutationPending}
              className="rounded-full bg-[hsl(var(--primary))] px-3 py-1.5 text-[10px] font-bold text-[hsl(var(--primary-foreground))] shadow-[0_6px_16px_hsl(183_91%_45%_/_0.2)] transition-transform hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-50"
              data-testid="button-add-memory"
            >
              add memory
            </button>
          </div>
        </div>

        {draft && (
          <div className="mx-5 mb-3 rounded-[15px] border border-[hsl(var(--primary)/0.3)] bg-[hsl(var(--primary)/0.06)] p-3.5 sm:mx-7">
            <div className="mb-2 flex items-center justify-between">
              <p className="font-mono text-[9px] uppercase tracking-[0.15em] text-[hsl(var(--primary))]">
                {draft.id ? 'edit memory' : 'new memory'}
              </p>
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"
                aria-label="Cancel memory edit"
              >
                <X size={13} />
              </button>
            </div>
            <textarea
              value={draft.content}
              onChange={(event) =>
                setDraft((current) =>
                  current ? { ...current, content: event.target.value } : current,
                )
              }
              placeholder="Write one useful fact, preference, goal, or instruction..."
              rows={3}
              className="w-full resize-none rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background)/0.7)] px-3 py-2 text-[12px] leading-relaxed outline-none focus:border-[hsl(var(--primary)/0.65)]"
              aria-label="Memory content"
              data-testid="input-memory-content"
            />
            <div className="mt-2 grid grid-cols-2 gap-2">
              <input
                value={draft.category}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, category: event.target.value } : current,
                  )
                }
                placeholder="Category"
                className="h-8 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background)/0.7)] px-2.5 text-[11px] outline-none focus:border-[hsl(var(--primary)/0.65)]"
                aria-label="Memory category"
                data-testid="input-memory-category"
              />
              <input
                value={draft.projectContext}
                onChange={(event) =>
                  setDraft((current) =>
                    current
                      ? { ...current, projectContext: event.target.value }
                      : current,
                  )
                }
                placeholder="Project or context (optional)"
                className="h-8 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background)/0.7)] px-2.5 text-[11px] outline-none focus:border-[hsl(var(--primary)/0.65)]"
                aria-label="Memory project or context"
                data-testid="input-memory-context"
              />
            </div>
            <div className="mt-2 flex items-center justify-between gap-3">
              <label className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">
                importance
                <select
                  value={draft.importance}
                  onChange={(event) =>
                    setDraft((current) =>
                      current
                        ? { ...current, importance: Number(event.target.value) }
                        : current,
                    )
                  }
                  className="h-7 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background)/0.7)] px-1.5 text-[10px] outline-none"
                  aria-label="Memory importance"
                >
                  {[1, 2, 3, 4, 5].map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={saveDraft}
                disabled={!draft.content.trim() || !draft.category.trim() || mutationPending}
                className="flex items-center gap-1.5 rounded-full bg-[hsl(var(--secondary))] px-3 py-1.5 text-[10px] font-bold text-[hsl(var(--secondary-foreground))] transition-colors hover:bg-[hsl(var(--secondary)/0.8)] disabled:cursor-not-allowed disabled:opacity-45"
                data-testid="button-save-memory"
              >
                <Save size={11} />
                save
              </button>
            </div>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 sm:px-7">
          {memoryQuery.isError && (
            <div className="rounded-[13px] border border-[hsl(var(--destructive)/0.25)] bg-[hsl(var(--destructive)/0.07)] px-3 py-3 text-[11px] leading-relaxed">
              {getAssistantErrorMessage(memoryQuery.error)}
            </div>
          )}
          {mutationError && (
            <div className="mb-3 rounded-[13px] border border-[hsl(var(--destructive)/0.25)] bg-[hsl(var(--destructive)/0.07)] px-3 py-3 text-[11px] leading-relaxed">
              {getAssistantErrorMessage(mutationError)}
            </div>
          )}
          {!memoryQuery.isPending && !memoryQuery.isError && memories.length === 0 && (
            <div className="grid min-h-[220px] place-items-center rounded-[15px] border border-dashed border-[hsl(var(--border))] px-8 text-center">
              <div>
                <Brain size={22} className="mx-auto mb-3 text-[hsl(var(--primary)/0.7)]" />
                <p className="text-[13px] font-semibold">
                  {search || category !== 'all' ? 'No matching memories' : 'Nothing saved yet'}
                </p>
                <p className="mt-1.5 text-[11px] leading-relaxed text-[hsl(var(--muted-foreground))]">
                  {search || category !== 'all'
                    ? 'Try a different search or category.'
                    : 'Ask Jarvis to remember something, or add one here.'}
                </p>
              </div>
            </div>
          )}
          <div className="space-y-2.5">
            {memories.map((memory) => (
              <article
                key={memory.id}
                className="rounded-[15px] border border-[hsl(var(--border)/0.8)] bg-[hsl(var(--card)/0.68)] p-3.5 transition-colors hover:border-[hsl(var(--primary)/0.35)]"
                data-testid={`memory-${memory.id}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <span className="flex items-center gap-1">
                    <span className="rounded-full bg-[hsl(var(--primary)/0.1)] px-2 py-1 font-mono text-[8px] uppercase tracking-[0.11em] text-[hsl(var(--primary))]">
                      {memory.category}
                    </span>
                    {memory.archivedAt && (
                      <span className="rounded-full bg-[hsl(var(--muted))] px-2 py-1 font-mono text-[8px] uppercase tracking-[0.11em]">
                        archived
                      </span>
                    )}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => toggleArchived(memory)}
                      className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]"
                      aria-label={memory.archivedAt ? 'Restore memory' : 'Archive memory'}
                      data-testid={`button-archive-memory-${memory.id}`}
                    >
                      {memory.archivedAt ? <ArchiveRestore size={12} /> : <Archive size={12} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => startEdit(memory)}
                      className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))]"
                      aria-label="Edit memory"
                      data-testid={`button-edit-memory-${memory.id}`}
                    >
                      <Edit3 size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeMemory(memory)}
                      className="rounded-md p-1.5 text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--destructive)/0.1)] hover:text-[hsl(var(--destructive))]"
                      aria-label={armed === `memory-${memory.id}` ? 'Confirm delete memory' : 'Delete memory'}
                      data-testid={`button-delete-memory-${memory.id}`}
                    >
                      {armed === `memory-${memory.id}` ? <span className="text-[10px] font-bold text-[hsl(var(--destructive))]">Delete?</span> : <Trash2 size={12} />}
                    </button>
                  </div>
                </div>
                <p className="mt-2 text-[12px] leading-relaxed">{memory.content}</p>
                <div className="mt-3 flex items-center justify-between gap-2 font-mono text-[8px] uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]">
                  <span className="truncate">
                    {memory.projectContext ? `${memory.projectContext} · ` : ''}
                    updated {new Date(memory.updatedAt).toLocaleDateString()}
                    {memory.source ? ` · from ${memory.source.replace('tool:', '')}` : ''}
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <span>weight</span>
                    <span className="flex gap-0.5">
                      {[1, 2, 3, 4, 5].map((value) => (
                        <span
                          key={value}
                          className={`size-1 rounded-full ${
                            value <= memory.importance
                              ? 'bg-[hsl(var(--primary))]'
                              : 'bg-[hsl(var(--border))]'
                          }`}
                        />
                      ))}
                    </span>
                  </span>
                </div>
              </article>
            ))}
          </div>
        </div>
        </>
        )}
      </section>
    </div>
  );
}

function Home() {
  const [messages, setMessages] = useState<ChatMessage[]>(loadPersistedMessages);
  const [draft, setDraft] = useState('');
  const [language, setLanguage] = useState<Language>(() => {
    try {
      return window.localStorage.getItem(LANGUAGE_STORAGE_KEY) === 'ml' ? 'ml' : 'en';
    } catch {
      return 'en';
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    } catch {
      // The choice still applies for this visit.
    }
  }, [language]);
  const [activeConversationId, setActiveConversationId] = useState<string | undefined>(undefined);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [voiceOutput, setVoiceOutput] = useState(true);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState('');
  // A document attached in the chat box: saved to Memory at once, then named in the next message.
  const [attachment, setAttachment] = useState<{ filename: string; ok: boolean; note: string } | null>(null);
  const [attaching, setAttaching] = useState(false);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const [assistantStatus, setAssistantStatus] = useState<AssistantStatus>('online');
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [bylawsOpen, setBylawsOpen] = useState(false);
  const [integrationsOpen, setIntegrationsOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { armed: chatArmed, confirm: confirmChatDelete } = useTwoStepConfirm();
  const [approvalBusy, setApprovalBusy] = useState(false);
  const lastMessageRef = useRef('');
  const activeConversationIdRef = useRef<string | undefined>(undefined);
  const sendingRef = useRef(false);
  const loadingConversationRef = useRef(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const recognitionRef = useRef<RecognitionInstance | null>(null);
  const recognitionSessionRef = useRef(0);
  const voiceBaseDraftRef = useRef('');
  const speechRunRef = useRef(0);
  const [availableVoiceLanguages, setAvailableVoiceLanguages] = useState<Language[]>([]);
  // Live state of the request in progress (streamed text and tool steps).
  const [working, setWorking] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [runSteps, setRunSteps] = useState<RunStep[]>([]);
  const [chatError, setChatError] = useState<string | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const streamAbortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef<string | undefined>(undefined);
  // Each send gets a token; only the latest send may update the live UI.
  const sendTokenRef = useRef(0);

  const fetchConversations = async (): Promise<ConversationSummary[]> => {
    const response = await customFetch<ConversationSummary[]>(CONVERSATIONS_API, { method: 'GET' });
    const sorted = [...response].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    setConversations(sorted);
    return sorted;
  };

  // Updates the ref synchronously so in-flight sends never read a stale conversation id.
  const selectConversation = (conversationId: string | undefined) => {
    activeConversationIdRef.current = conversationId;
    setActiveConversationId(conversationId);
    if (conversationId) window.localStorage.setItem(ACTIVE_CONVERSATION_STORAGE_KEY, conversationId);
    else window.localStorage.removeItem(ACTIVE_CONVERSATION_STORAGE_KEY);
  };

  const createConversationApi = async (title = 'New conversation'): Promise<ConversationSummary> => {
    const conversation = await customFetch<ConversationSummary>(CONVERSATIONS_API, {
      method: 'POST',
      body: JSON.stringify({ title }),
    });
    setConversations((current) => [conversation, ...current]);
    selectConversation(conversation.id);
    return conversation;
  };

  const persistMessage = async (conversationId: string, message: ChatMessage): Promise<void> => {
    await customFetch(MESSAGES_API(conversationId), {
      method: 'POST',
      body: JSON.stringify({ role: message.role, content: message.content }),
    });
  };

  const fetchConversation = async (conversationId: string): Promise<ConversationDetail> =>
    customFetch<ConversationDetail>(`${CONVERSATIONS_API}/${conversationId}`, { method: 'GET' });

  const loadConversation = async (conversationId: string): Promise<void> => {
    loadingConversationRef.current = true;
    try {
      const response = await fetchConversation(conversationId);
      setMessages(response.messages.length > 0
        ? response.messages.map((message) => ({
            id: message.id,
            role: message.role,
            content: message.content,
            timestamp: new Date(message.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
          }))
        : [{ ...welcomeMessage, id: `welcome-${conversationId}`, timestamp: now() }]);
      selectConversation(conversationId);
      void restorePendingApproval(conversationId);
    } finally {
      loadingConversationRef.current = false;
    }
  };

  // An approval waiting on the server survives a page refresh: show its card again.
  const restorePendingApproval = async (conversationId: string): Promise<void> => {
    try {
      const runs = await customFetch<ConversationRun[]>(`/api/runs?conversationId=${conversationId}`, { method: 'GET' });
      const waiting = runs.find((run) => run.pendingApproval);
      if (waiting?.pendingApproval && activeConversationIdRef.current === conversationId) {
        setPendingApproval({ ...waiting.pendingApproval, conversationId, runId: waiting.id });
      }
    } catch {
      // Without task status the conversation still works; the card just is not restored.
    }
  };

  const createConversationForMessage = async (message: string): Promise<string> => {
    const currentId = activeConversationIdRef.current;
    if (currentId) return currentId;
    const title = message.slice(0, 60) || 'New conversation';
    const conversation = await createConversationApi(title);
    return conversation.id;
  };

  const deleteConversation = async (conversationId: string) => {
    try {
      await customFetch(`${CONVERSATIONS_API}/${conversationId}`, { method: 'DELETE' });
      const remaining = conversations.filter((conversation) => conversation.id !== conversationId);
      setConversations(remaining);

      if (activeConversationIdRef.current === conversationId) {
        if (remaining[0]) {
          await loadConversation(remaining[0].id);
        } else {
          selectConversation(undefined);
          setMessages([{ ...welcomeMessage, id: `welcome-${Date.now()}`, timestamp: now() }]);
        }
      }
      setNotice('Conversation deleted.');
    } catch {
      setNotice('Conversation could not be deleted. Please try again.');
    }
  };

  const speechWindow =
    typeof window !== 'undefined' ? (window as SpeechWindow) : null;
  const SpeechRecognition =
    speechWindow?.SpeechRecognition ?? speechWindow?.webkitSpeechRecognition;
  const recognitionAvailable = Boolean(SpeechRecognition);
  const speechAvailable =
    typeof window !== 'undefined' && 'speechSynthesis' in window;

  const stopListening = () => {
    recognitionSessionRef.current += 1;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    setListening(false);

    try {
      recognition?.stop();
    } catch {
      recognition?.abort?.();
    }
  };

  const cancelSpeech = () => {
    speechRunRef.current += 1;
    window.speechSynthesis?.cancel();
    setAssistantStatus((current) => current === 'speaking' ? 'online' : current);
  };

  const speak = (content: string, replyLanguage: Language) => {
    if (!speechAvailable) {
      setAssistantStatus('error');
      setNotice('Speech output is not available in this browser.');
      return;
    }

    stopListening();
    cancelSpeech();
    const speechRun = speechRunRef.current;
    const suitableVoice = findSuitableVoice(window.speechSynthesis.getVoices(), replyLanguage);
    setAssistantStatus('speaking');
    const utterance = new SpeechSynthesisUtterance(content);
    utterance.lang = languages[replyLanguage].speech;
    utterance.rate = replyLanguage === 'ml' ? 0.92 : 0.97;
    utterance.pitch = 1;
    utterance.volume = 1;
    if (suitableVoice) utterance.voice = suitableVoice;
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

  const startListening = () => {
    if (!recognitionAvailable || !SpeechRecognition) {
      setNotice('Voice input needs Chrome or Edge (Firefox does not support it). You can still type to me.');
      return;
    }
    if (recognitionRef.current || listening) {
      stopListening();
      return;
    }

    const recognition = new SpeechRecognition();
    const sessionId = recognitionSessionRef.current + 1;
    recognitionSessionRef.current = sessionId;
    const isCurrentSession = () =>
      recognitionSessionRef.current === sessionId && recognitionRef.current === recognition;
    recognition.lang = languages[language].speech;
    recognition.continuous = false;
    recognition.interimResults = true;
    voiceBaseDraftRef.current = draft.trim();
    recognition.onresult = (event) => {
      if (!isCurrentSession()) return;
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
      if (!isCurrentSession()) return;
      setListening(false);
      recognitionRef.current = null;
      const failure = recognitionErrorMessage(event.error);
      setNotice(failure.message);
      if (failure.isExpected) {
        setAssistantStatus('online');
      } else {
        setAssistantStatus('error');
      }
    };
    recognition.onend = () => {
      if (!isCurrentSession()) return;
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
      if (!isCurrentSession()) return;
      recognitionSessionRef.current += 1;
      recognitionRef.current = null;
      setListening(false);
      setAssistantStatus('error');
      setNotice('Voice input could not start. Check microphone permission and try again.');
    }
  };

/** Uploads a file from the chat box. It is saved like an upload in Memory; the chip shows whether its text was read. */
  const attachDocument = async (file: File | undefined) => {
    if (attachInputRef.current) attachInputRef.current.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setNotice(language === 'ml' ? 'ഡോക്യുമെന്റുകൾ പരമാവധി 5 MB ആകാം.' : 'Documents can be at most 5 MB.');
      return;
    }
    setAttaching(true);
    setNotice('');
    try {
      const contentBase64 = await fileToBase64(file);
      const result = await customFetch<{ record: { status: string; fields: Array<{ label: string; value: string }> }; created: boolean }>('/api/documents', {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, mimeType: file.type || 'application/octet-stream', contentBase64 }),
      });
      const problem = result.record.fields.find((field) => field.label === 'Extraction problem')?.value;
      const read = result.record.status === 'extracted';
      const byOcr = read && Boolean(problem?.includes('OCR'));
      setAttachment({
        filename: file.name,
        ok: read,
        note: read
          ? (byOcr ? 'Read by OCR' : 'Read') + (result.created ? ' and saved' : ' (already saved)')
          : (problem ?? 'Saved, but its text could not be read'),
      });
    } catch (error) {
      const message = (error as { data?: { error?: string } } | undefined)?.data?.error;
      setNotice(message ?? (language === 'ml' ? 'ഡോക്യുമെന്റ് അപ്‌ലോഡ് ചെയ്യാനായില്ല.' : 'The document could not be uploaded. Please try again.'));
    } finally {
      setAttaching(false);
    }
  };

  /** Sends the draft; with a document attached, the message names it so Jarvis can find and read it. */
  const sendDraft = () => {
    if (pagesPreview) return;
    if (sendingRef.current || attaching) return;
    if (!attachment) {
      void handleSend(draft);
      return;
    }
    const request = draft.trim() || (language === 'ml' ? 'ഇത് വായിച്ച് ചുരുക്കി പറയൂ.' : 'Please read it and summarise it.');
    const message = `[Attached document: ${attachment.filename}] ${request}`;
    setAttachment(null);
    void handleSend(message);
  };

  const handleSend = async (rawMessage: string, appendUser = true) => {
    const message = rawMessage.trim();
    if (!message || sendingRef.current || loadingConversationRef.current) return;

    sendingRef.current = true;
    setNotice('');
    setAssistantStatus('thinking');
    lastMessageRef.current = message;
    const requestLanguage = language;
    // The static greeting is UI only, not conversation context. Each history item is
    // capped at the API's 4000-character limit so one long reply cannot make every
    // later request in the conversation fail validation.
    const history = messages
      .filter(({ id, content }) => !id.startsWith('welcome') && content.trim().length > 0)
      .slice(-20)
      .map(({ role, content }) => ({ role, content: content.slice(0, 4000) }));
    const userMessage: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: message,
      timestamp: now(),
    };
    let conversationId: string;
    try {
      conversationId = await createConversationForMessage(message);
      if (appendUser) await persistMessage(conversationId, userMessage);
    } catch {
      sendingRef.current = false;
      setAssistantStatus('error');
      setNotice('Conversation could not be saved. Please try again.');
      return;
    }
    if (appendUser && activeConversationIdRef.current === conversationId) {
      setMessages((current) => [...current, userMessage]);
    }
    setDraft('');
    const token = ++sendTokenRef.current;
    const isCurrent = () => sendTokenRef.current === token && activeConversationIdRef.current === conversationId;
    const controller = new AbortController();
    streamAbortRef.current = controller;
    runIdRef.current = undefined;
    setWorking(true);
    setStreamingText('');
    setRunSteps([]);
    setChatError(null);

    const outcome: {
      reply?: string;
      approval?: PendingApproval;
      failure?: string;
      cancelled?: boolean;
    } = {};
    try {
      await streamAgentChat(
        { conversationId, message, history, clientRequestId: crypto.randomUUID(), language: requestLanguage },
        controller.signal,
        (event) => {
          switch (event.event) {
            case 'run':
              if (sendTokenRef.current === token) runIdRef.current = event.data.runId;
              break;
            case 'delta':
              if (isCurrent()) setStreamingText((current) => current + event.data.text);
              break;
            case 'reset':
              if (isCurrent()) setStreamingText('');
              break;
            case 'step':
              if (isCurrent()) setRunSteps((current) => upsertStep(current, event.data.step));
              break;
            case 'done':
              outcome.reply = event.data.reply;
              break;
            case 'approval':
              outcome.approval = { ...event.data.approval, conversationId, runId: event.data.runId };
              break;
            case 'cancelled':
              outcome.cancelled = true;
              break;
            case 'error':
              outcome.failure = event.data.error;
              break;
          }
        },
      );
    } catch (error) {
      if (controller.signal.aborted) outcome.cancelled = true;
      else outcome.failure = error instanceof Error ? error.message : 'Jarvis could not complete that request. Please try again.';
    }

    const latest = sendTokenRef.current === token;
    if (latest) {
      sendingRef.current = false;
      streamAbortRef.current = null;
      runIdRef.current = undefined;
      setWorking(false);
      setStreamingText('');
      setRunSteps([]);
    }

    if (outcome.reply) {
      const assistantMessage: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: outcome.reply,
        timestamp: now(),
      };
      void persistMessage(conversationId, assistantMessage).catch(() => {
        setNotice('Jarvis replied, but the reply could not be saved.');
      });
      if (activeConversationIdRef.current === conversationId) {
        setMessages((current) => [...current, assistantMessage]);
      }
      if (latest) {
        if (voiceOutput) speak(outcome.reply, requestLanguage);
        else setAssistantStatus('online');
      }
      return;
    }
    if (!latest) return;
    if (outcome.approval) {
      setPendingApproval(outcome.approval);
      setAssistantStatus('online');
      setNotice('Jarvis needs your approval before continuing.');
      return;
    }
    if (outcome.cancelled) {
      setAssistantStatus('online');
      setNotice('Stopped. Nothing more will run for that message.');
      return;
    }
    setAssistantStatus('error');
    setChatError(outcome.failure ?? 'Jarvis could not complete that request. Please try again.');
  };

  // Stops the running task on the server; falls back to dropping the connection,
  // which the server also treats as a cancellation.
  const stopRun = async () => {
    const controller = streamAbortRef.current;
    if (!controller) return;
    setNotice('Stopping…');
    const runId = runIdRef.current;
    if (runId) {
      try {
        await customFetch(`/api/runs/${runId}/cancel`, { method: 'POST' });
        return;
      } catch {
        // Fall back to closing the stream.
      }
    }
    controller.abort();
  };

  const decideApproval = async (decision: 'approve' | 'reject') => {
    if (!pendingApproval || approvalBusy) return;
    const approval = pendingApproval;
    setApprovalBusy(true);
    setChatError(null);
    let poll: number | undefined;
    if (decision === 'approve') {
      setAssistantStatus('thinking');
      setRunSteps([]);
      const runId = approval.runId;
      if (runId) {
        // Show the approved task's steps while it runs.
        poll = window.setInterval(() => {
          void customFetch<{ steps: RunStep[] }>(`/api/runs/${runId}`, { method: 'GET' })
            .then((run) => setRunSteps(run.steps))
            .catch(() => undefined);
        }, 1000);
      }
    }
    try {
      const payload = decision === 'approve'
        ? await approveAssistantAction(approval.id)
        : await rejectAssistantAction(approval.id);
      const reply = (payload as { reply?: string }).reply;
      if (decision === 'approve' && reply) {
        const assistantMessage: ChatMessage = { id: `assistant-${Date.now()}`, role: 'assistant', content: reply, timestamp: now() };
        const approvalConversationId = approval.conversationId;
        if (approvalConversationId) {
          void persistMessage(approvalConversationId, assistantMessage).catch(() => {
            setNotice('Jarvis replied, but the reply could not be saved.');
          });
        }
        if (!approvalConversationId || activeConversationIdRef.current === approvalConversationId) {
          setMessages((current) => [...current, assistantMessage]);
        }
        if (voiceOutput) speak(reply, language);
      }
      setPendingApproval(null);
      setNotice(decision === 'approve' ? 'Approved and completed.' : 'Action rejected. Jarvis stopped that task.');
      setAssistantStatus('online');
    } catch (error) {
      const next = (error as { data?: { approval?: StreamApproval } } | undefined)?.data?.approval;
      if (decision === 'approve' && next) {
        // The approved step ran; the task needs another approval to continue.
        setPendingApproval({ ...next, conversationId: approval.conversationId, runId: approval.runId });
        setAssistantStatus('online');
        setNotice('Approved. Jarvis needs one more approval to continue.');
      } else {
        // 409 means the approval was already used, rejected or expired: drop the stale card.
        if ((error as { status?: number } | undefined)?.status === 409) setPendingApproval(null);
        setAssistantStatus('error');
        setNotice(getAssistantErrorMessage(error));
      }
    } finally {
      if (poll !== undefined) window.clearInterval(poll);
      setRunSteps([]);
      setApprovalBusy(false);
    }
  };

  // Ticks once a second while an approval is open, for its countdown.
  useEffect(() => {
    if (!pendingApproval) return;
    setClock(Date.now());
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pendingApproval]);

  useEffect(() => {
    if (!speechAvailable) {
      setAvailableVoiceLanguages([]);
      return;
    }

    const refreshAvailableVoices = () => {
      const voices = window.speechSynthesis.getVoices();
      setAvailableVoiceLanguages(
        (Object.keys(languages) as Language[]).filter((voiceLanguage) =>
          Boolean(findSuitableVoice(voices, voiceLanguage)),
        ),
      );
    };

    refreshAvailableVoices();
    window.speechSynthesis.addEventListener('voiceschanged', refreshAvailableVoices);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', refreshAvailableVoices);
    };
  }, [speechAvailable]);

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
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  useEffect(() => {
    const initializeConversations = async () => {
      try {
        const available = await fetchConversations();
        const selectedId = window.localStorage.getItem(ACTIVE_CONVERSATION_STORAGE_KEY);
        if (selectedId && available.some((conversation) => conversation.id === selectedId)) {
          await loadConversation(selectedId);
          return;
        }

        const storedMessages = loadPersistedMessages().filter(
          (message) => !(message.role === 'assistant' && message.content === welcomeMessage.content),
        );
        const migrationComplete = window.localStorage.getItem(CONVERSATION_MIGRATION_STORAGE_KEY) === 'complete';
        if (!migrationComplete && storedMessages.length > 0) {
          let progress = getLegacyMigrationProgress();
          if (!progress) {
            const conversation = await createConversationApi('Migrated conversation');
            progress = { conversationId: conversation.id, nextMessageIndex: 0 };
            window.localStorage.setItem(CONVERSATION_MIGRATION_STORAGE_KEY, JSON.stringify(progress));
          }

          const existing = await fetchConversation(progress.conversationId);
          let nextMessageIndex = progress.nextMessageIndex;
          while (
            nextMessageIndex < storedMessages.length &&
            existing.messages[nextMessageIndex]?.role === storedMessages[nextMessageIndex].role &&
            existing.messages[nextMessageIndex]?.content === storedMessages[nextMessageIndex].content
          ) {
            nextMessageIndex += 1;
          }

          for (let index = nextMessageIndex; index < storedMessages.length; index += 1) {
            await persistMessage(progress.conversationId, storedMessages[index]);
            window.localStorage.setItem(
              CONVERSATION_MIGRATION_STORAGE_KEY,
              JSON.stringify({ conversationId: progress.conversationId, nextMessageIndex: index + 1 }),
            );
          }
          window.localStorage.setItem(CONVERSATION_MIGRATION_STORAGE_KEY, 'complete');
          await loadConversation(progress.conversationId);
          return;
        }

        if (available.length > 0) await loadConversation(available[0].id);
      } catch {
        setNotice('Previous conversations could not be loaded.');
      }
    };
    void initializeConversations();
  }, []);

  useEffect(() => {
    return () => {
      stopListening();
      cancelSpeech();
    };
  }, []);

  useEffect(() => {
    composerRef.current?.focus();
  }, []);

  // The conversation row is created lazily by the first send (createConversationForMessage),
  // so New Chat is synchronous: no empty rows and no window where a send targets the old chat.
  const startNewConversation = () => {
    // A task still running for the previous chat keeps going and saves its reply there;
    // it just stops updating this screen.
    sendTokenRef.current += 1;
    sendingRef.current = false;
    streamAbortRef.current = null;
    setWorking(false);
    setStreamingText('');
    setRunSteps([]);
    setChatError(null);
    selectConversation(undefined);
    setMessages([{ ...welcomeMessage, id: `welcome-${Date.now()}`, timestamp: now() }]);
    setDraft('');
    setNotice('');
    setAssistantStatus('online');
    stopListening();
    cancelSpeech();
    composerRef.current?.focus();
  };

  return (
    <div className="jarvis-shell min-h-[100dvh] text-[hsl(var(--foreground))]">
      <div className="mx-auto flex min-h-[100dvh] max-w-[1500px]">
        {sidebarOpen && (
          <div className="fixed inset-0 z-40 bg-[hsl(214_80%_2%/0.7)] backdrop-blur-sm md:hidden" onClick={() => setSidebarOpen(false)} aria-hidden="true" />
        )}
        <aside className={`${sidebarOpen ? 'fixed inset-y-0 left-0 z-50 flex overflow-y-auto shadow-[0_0_40px_hsl(188_100%_55%_/_0.25)]' : 'hidden'} w-[260px] shrink-0 flex-col border-r border-[hsl(var(--sidebar-border))] bg-[hsl(var(--sidebar))] px-5 py-6 text-[hsl(var(--sidebar-foreground))] md:static md:z-auto md:flex md:w-[248px] md:shadow-none`} data-testid="sidebar">
          <AppLogo />
          <div className="mt-12">
            <p className="px-2 font-mono text-[9px] uppercase tracking-[0.21em] text-[hsl(var(--sidebar-foreground)/0.45)]">
              console
            </p>
            <div className="jarvis-card mt-3 rounded-[14px] px-3 py-3.5">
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
            <button type="button" onClick={() => { setSidebarOpen(false); setWorkspaceOpen(true); }} className="mt-2 flex w-full items-center gap-2.5 rounded-[12px] px-3 py-2.5 text-left text-[12px] font-semibold hover:bg-[hsl(var(--sidebar-accent))]"><FileText size={14} /> IDE, terminal &amp; reminders</button>
            <button type="button" onClick={() => { setSidebarOpen(false); setBylawsOpen(true); }} className="mt-2 flex w-full items-center gap-2.5 rounded-[12px] px-3 py-2.5 text-left text-[12px] font-semibold hover:bg-[hsl(var(--sidebar-accent))]"><FileText size={14} /> Bylaws</button>
<button
              type="button"
              onClick={() => { setSidebarOpen(false); setMemoryOpen(true); }}
              className="mt-2 flex w-full items-center gap-2.5 rounded-[12px] px-3 py-2.5 text-left text-[12px] font-semibold transition-colors hover:bg-[hsl(var(--sidebar-accent))]"
              data-testid="button-open-memory"
            >
              <Brain size={14} className="text-[hsl(var(--sidebar-primary))]" />
              Memory
            </button>
            <button
              type="button"
              onClick={() => { setSidebarOpen(false); setIntegrationsOpen(true); }}
              className="flex w-full items-center gap-2.5 rounded-[12px] px-3 py-2.5 text-left text-[12px] font-semibold transition-colors hover:bg-[hsl(var(--sidebar-accent))]"
              data-testid="button-open-integrations"
            >
              <Plug size={14} className="text-[hsl(var(--sidebar-primary))]" />
              Tools &amp; integrations
            </button>
            <button type="button" onClick={() => { setSidebarOpen(false); setBrowserOpen(true); }} className="flex w-full items-center gap-2.5 rounded-[12px] px-3 py-2.5 text-left text-[12px] font-semibold transition-colors hover:bg-[hsl(var(--sidebar-accent))]">
              <Globe size={14} className="text-[hsl(var(--sidebar-primary))]" /> Browser dashboard
            </button>
          </div>

          <div className="mt-7 min-h-0 flex-1">
            <div className="flex items-center justify-between px-2">
              <p className="font-mono text-[9px] uppercase tracking-[0.21em] text-[hsl(var(--sidebar-foreground)/0.45)]">
                old chats
              </p>
              <button
                type="button"
                onClick={() => { setSidebarOpen(false); void startNewConversation(); }}
                className="grid size-6 place-items-center rounded-md text-[hsl(var(--sidebar-foreground)/0.6)] transition-colors hover:bg-[hsl(var(--sidebar-accent))] hover:text-[hsl(var(--sidebar-foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                aria-label="Start a new chat"
                data-testid="button-sidebar-new-conversation"
              >
                <Plus size={14} />
              </button>
            </div>
            <div className="mt-2 max-h-[30vh] space-y-1 overflow-y-auto">
              {conversations.map((conversation) => (
                <div key={conversation.id} className="group flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => { setSidebarOpen(false); void loadConversation(conversation.id); }}
                    disabled={working}
                    className={`min-w-0 flex-1 truncate rounded-lg px-3 py-2 text-left text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] ${
                      activeConversationId === conversation.id
                        ? 'bg-[hsl(var(--sidebar-accent))] font-semibold text-[hsl(var(--sidebar-foreground))]'
                        : 'text-[hsl(var(--sidebar-foreground)/0.62)] hover:bg-[hsl(var(--sidebar-accent)/0.65)] hover:text-[hsl(var(--sidebar-foreground))]'
                    }`}
                    data-testid={`conversation-${conversation.id}`}
                  >
                    {conversation.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => confirmChatDelete(conversation.id, () => void deleteConversation(conversation.id))}
                    disabled={working}
                    className="rounded-md p-1.5 text-[hsl(var(--sidebar-foreground)/0.5)] opacity-70 transition-opacity hover:bg-[hsl(var(--sidebar-accent))] hover:text-[hsl(var(--accent))] hover:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:opacity-30"
                    aria-label={chatArmed === conversation.id ? `Confirm delete ${conversation.title}` : `Delete ${conversation.title}`}
                    data-testid={`button-delete-conversation-${conversation.id}`}
                  >
                    {chatArmed === conversation.id
                      ? <span className="whitespace-nowrap rounded bg-[hsl(var(--destructive))] px-1.5 py-0.5 text-[10px] font-bold text-white">Delete?</span>
                      : <Trash2 size={13} />}
                  </button>
                </div>
              ))}
              {conversations.length === 0 && (
                <p className="px-3 py-2 text-[11px] text-[hsl(var(--sidebar-foreground)/0.45)]">
                  No saved chats yet.
                </p>
              )}
            </div>
          </div>

          <div className="mt-auto border-t border-[hsl(var(--sidebar-border))] pt-4">
            <div className="flex items-center gap-3 px-2">
              <div className="grid size-9 place-items-center rounded-full bg-[hsl(var(--accent))] font-serif text-sm font-bold text-[hsl(var(--accent-foreground))]">
                O
              </div>
              <div className="min-w-0">
                <p className="truncate text-[12px] font-semibold">Oman</p>
                <p className="mt-0.5 truncate font-mono text-[9px] uppercase tracking-[0.12em] text-[hsl(var(--sidebar-foreground)/0.45)]">
                  typing centre
                </p>
              </div>
              <ChevronDown className="ml-auto text-[hsl(var(--sidebar-foreground)/0.45)]" size={15} />
            </div>
          </div>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          {pagesPreview && <div role="status" className="border-b border-[hsl(var(--border))] bg-[hsl(var(--primary)/0.1)] px-4 py-3 text-sm sm:px-7">GitHub Pages preview · The Jarvis API is hosted separately. Chat and browser controls are available in the local app.</div>}
          <header className="flex items-center justify-between border-b border-[hsl(var(--border)/0.76)] bg-[hsl(var(--background)/0.72)] px-4 py-4 backdrop-blur-xl sm:px-7 lg:px-10">
            <div className="flex items-center gap-2.5 md:hidden">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                className="grid size-9 place-items-center rounded-full border border-[hsl(var(--primary)/0.4)] text-[hsl(var(--primary))] shadow-[0_0_12px_hsl(188_100%_55%_/_0.2)]"
                aria-label="Open menu and old chats"
                data-testid="button-open-sidebar"
              >
                <Menu size={16} />
              </button>
              <AppLogo compact />
            </div>
            <div className="hidden items-center gap-2 md:flex">
              <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-[hsl(var(--muted-foreground))]">
                current channel
              </span>
              <span className="size-1 rounded-full bg-[hsl(var(--primary))]" />
              <span className="text-[12px] font-semibold">Oman’s workspace</span>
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
              <button type="button" onClick={() => setBylawsOpen(true)} className="rounded-full border border-[hsl(var(--border))] px-3 py-2 text-[10px] font-bold uppercase">Bylaws</button>
<button
                type="button"
                onClick={() => setMemoryOpen(true)}
                className="hidden items-center gap-1.5 rounded-full border border-[hsl(var(--border))] px-3 py-2 text-[10px] font-bold uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] sm:flex"
                aria-label="Open memory"
                data-testid="button-open-memory-header"
              >
                <Brain size={13} />
                <span className="hidden sm:inline">memory</span>
              </button>
              <button type="button" onClick={() => setBrowserOpen(true)} aria-label="Open browser dashboard" className="hidden items-center gap-1.5 rounded-full border border-[hsl(var(--border))] px-3 py-2 text-[10px] font-bold uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] sm:flex">
                <Globe size={13} /> browser
              </button>
              <button
                type="button"
                onClick={() => setIntegrationsOpen(true)}
                className="hidden items-center gap-1.5 rounded-full border border-[hsl(var(--border))] px-3 py-2 text-[10px] font-bold uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))] transition-colors hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] sm:flex"
                aria-label="Open tools and integrations"
                data-testid="button-open-integrations-header"
              >
                <Plug size={13} />
                <span className="hidden sm:inline">tools</span>
              </button>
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
                <h1 className="hud-boot font-serif text-[clamp(1.7rem,5.5vw,3rem)] font-bold uppercase leading-[1.05] tracking-[0.06em]">
                  <span className="hud-title">Systems online</span>
                  <br />
                  <span className="text-[clamp(1rem,2.6vw,1.35rem)] font-semibold normal-case tracking-[0.04em] text-[hsl(var(--accent))]">
                    What do you need, Oman?
                  </span>
                </h1>
                <div className="hud-divider mt-4 max-w-[420px]" />
                <p className="mt-3 max-w-[420px] font-mono text-[11px] uppercase leading-relaxed tracking-[0.12em] text-[hsl(var(--muted-foreground))]">
                  Memory · Gmail · Sheets · Telegram · Docs
                </p>
              </div>
              <div className="hud-boot origin-bottom-right scale-[0.68] pb-6 sm:scale-100">
                <HudCore state={listening ? 'listening' : assistantStatus} size={156} />
              </div>
            </section>

            <section className="flex-1 space-y-6 pb-36" aria-label="Assistant conversation">
              {messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  onSpeak={(content) => speak(content, language)}
                  onCopy={(content) => {
                    void navigator.clipboard?.writeText(content);
                    setNotice('Copied to clipboard.');
                  }}
                />
              ))}

              {pendingApproval && (!pendingApproval.conversationId || pendingApproval.conversationId === activeConversationId) && (() => {
                const remaining = timeLeft(pendingApproval.expiresAt, clock);
                return (
                  <div className="message-in ml-11 max-w-[430px] rounded-[15px] border border-[hsl(var(--primary)/0.35)] bg-[hsl(var(--primary)/0.07)] px-4 py-3" data-testid="approval-request">
                    <p className="flex justify-between gap-3 font-mono text-[9px] uppercase tracking-[0.14em] text-[hsl(var(--muted-foreground))]">
                      <span>Approval required · {pendingApproval.toolName}</span>
                      <span data-testid="approval-countdown">{remaining ? `expires in ${remaining}` : 'expired'}</span>
                    </p>
                    <p className="mt-2 text-[13px] font-semibold">{pendingApproval.title}</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-[hsl(var(--muted-foreground))]">{pendingApproval.summary}</p>
                    {approvalBusy && runSteps.length > 0 && (
                      <ul className="mt-2 space-y-1 font-mono text-[9px] uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]" data-testid="approval-steps">
                        {runSteps.map((step) => <li key={step.id}>{describeStep(step)}</li>)}
                      </ul>
                    )}
                    <div className="mt-3 flex gap-2">
                      {remaining ? (
                        <>
                          <button type="button" onClick={() => decideApproval('approve')} disabled={approvalBusy} data-testid="button-approve-action" className="rounded-full bg-[hsl(var(--primary))] px-3 py-1.5 text-[10px] font-bold text-[hsl(var(--primary-foreground))] disabled:opacity-50">{approvalBusy ? 'Working…' : 'Approve'}</button>
                          <button type="button" onClick={() => decideApproval('reject')} disabled={approvalBusy} data-testid="button-reject-action" className="rounded-full border border-[hsl(var(--border))] px-3 py-1.5 text-[10px] font-bold disabled:opacity-50">Reject</button>
                        </>
                      ) : (
                        <button type="button" onClick={() => { setPendingApproval(null); setNotice('The approval expired, so that action did not run. Ask again if you still want it.'); }} data-testid="button-dismiss-approval" className="rounded-full border border-[hsl(var(--border))] px-3 py-1.5 text-[10px] font-bold">Dismiss</button>
                      )}
                    </div>
                  </div>
                );
              })()}

              {messages.length === 1 && !working && (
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

              {working && (
                <div className="message-in flex gap-3" data-testid="status-thinking">
                  <div className="mt-1 grid size-8 shrink-0 place-items-center rounded-[11px] bg-[hsl(var(--primary)/0.14)]">
                    <Sparkles size={14} />
                  </div>
                  <div className="max-w-[86%] rounded-[18px] rounded-tl-[5px] border border-[hsl(var(--border)/0.82)] bg-[hsl(var(--card)/0.9)] px-4 py-3">
                    {runSteps.length > 0 && (
                      <ul className="mb-2 space-y-1 font-mono text-[9px] uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]" data-testid="run-steps">
                        {runSteps.map((step) => (
                          <li key={step.id} className={step.status === 'failed' ? 'text-[hsl(var(--destructive))]' : ''}>
                            {describeStep(step)}
                          </li>
                        ))}
                      </ul>
                    )}
                    {streamingText ? (
                      <p className="whitespace-pre-wrap text-[14px] leading-[1.65]" data-testid="streaming-text">{streamingText}</p>
                    ) : (
                      <div className="flex items-center gap-1.5 py-1">
                        <span className="thinking-dot size-1.5 rounded-full bg-[hsl(var(--primary))]" />
                        <span className="thinking-dot size-1.5 rounded-full bg-[hsl(var(--primary))]" />
                        <span className="thinking-dot size-1.5 rounded-full bg-[hsl(var(--primary))]" />
                        <span className="ml-1 font-mono text-[9px] uppercase tracking-[0.13em] text-[hsl(var(--muted-foreground))]">
                          thinking
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {chatError && !working && (
                <div className="message-in ml-11 flex max-w-[430px] items-center gap-3 rounded-[15px] border border-[hsl(var(--destructive)/0.25)] bg-[hsl(var(--destructive)/0.07)] px-3.5 py-3 text-[11px]" data-testid="status-error">
                  <p className="flex-1 leading-relaxed">
                    {chatError}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setChatError(null);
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
              {notice && !chatError && (
                <div className="mb-2 flex items-center gap-2 px-1 font-mono text-[9px] uppercase tracking-[0.1em] text-[hsl(var(--muted-foreground))]" data-testid="status-notice">
                  <Check size={11} className="text-[hsl(var(--primary))]" />
                  {notice}
                </div>
              )}
              <div className="jarvis-card relative rounded-[20px] p-2">
                {listening && <ListeningOrb onStop={stopListening} />}
                {(attaching || attachment) && (
                  <div className="mb-2 flex items-center gap-2 rounded-[12px] border border-[hsl(var(--border)/0.7)] bg-[hsl(var(--muted)/0.55)] px-3 py-2 text-[12px]" data-testid="attachment-chip">
                    {attaching ? <Loader2 size={14} className="shrink-0 animate-spin text-[hsl(var(--primary))]" /> : <FileText size={14} className={`shrink-0 ${attachment?.ok ? 'text-[hsl(var(--primary))]' : 'text-[hsl(var(--accent))]'}`} />}
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{attaching ? (language === 'ml' ? 'വായിക്കുന്നു…' : 'Reading the document…') : attachment?.filename}</div>
                      {!attaching && attachment && <div className="truncate text-[11px] text-[hsl(var(--muted-foreground))]">{attachment.note}</div>}
                    </div>
                    {!attaching && attachment && (
                      <button
                        type="button"
                        onClick={() => setAttachment(null)}
                        className="grid size-6 shrink-0 place-items-center rounded-md text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--primary)/0.14)] hover:text-[hsl(var(--foreground))]"
                        aria-label="Remove attachment from this message (the document stays saved in Memory)"
                        title="Remove from this message. The document stays saved in Memory."
                        data-testid="button-remove-attachment"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                )}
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
                  <button
                    type="button"
                    onClick={() => attachInputRef.current?.click()}
                    disabled={attaching || working}
                    className="mb-0.5 grid size-10 shrink-0 place-items-center rounded-[14px] bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))] transition-all hover:bg-[hsl(var(--primary)/0.14)] hover:text-[hsl(var(--foreground))] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                    aria-label="Attach a document"
                    title="Attach a document (PDF, Word, Excel, PowerPoint, text, image or scan - up to 5 MB)"
                    data-testid="button-attach"
                  >
                    <Paperclip size={17} />
                  </button>
                  <input
                    ref={attachInputRef}
                    type="file"
                    className="hidden"
                    onChange={(event) => void attachDocument(event.target.files?.[0])}
                    data-testid="input-attach"
                  />
                  <textarea
                    ref={composerRef}
                    disabled={pagesPreview}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault();
                        sendDraft();
                      }
                    }}
                    placeholder={attachment
                      ? (language === 'ml' ? 'ഈ ഡോക്യുമെന്റിനെക്കുറിച്ച് ചോദിക്കൂ...' : 'Ask about this document, or just send...')
                      : (language === 'ml' ? 'Jarvis-നോട് ചോദിക്കൂ...' : 'Ask Jarvis anything...')}
                    rows={1}
                    className="max-h-28 min-h-10 flex-1 resize-none bg-transparent px-1.5 py-2.5 text-[13px] leading-relaxed outline-none placeholder:text-[hsl(var(--muted-foreground)/0.68)]"
                    data-testid="input-message"
                    aria-label="Message Jarvis"
                  />
                  {working ? (
                    <button
                      type="button"
                      onClick={() => void stopRun()}
                      className="mb-0.5 grid size-10 shrink-0 place-items-center rounded-[14px] bg-[hsl(var(--accent))] text-[hsl(var(--accent-foreground))] transition-all hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                      aria-label="Stop Jarvis"
                      data-testid="button-stop"
                    >
                      <Square size={14} strokeWidth={2.5} fill="currentColor" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={sendDraft}
                      disabled={pagesPreview || (!draft.trim() && !attachment) || attaching}
                      className="mb-0.5 grid size-10 shrink-0 place-items-center rounded-[14px] bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))] shadow-[0_7px_18px_hsl(183_91%_45%_/_0.22)] transition-all hover:-translate-y-0.5 hover:shadow-[0_9px_21px_hsl(183_91%_45%_/_0.32)] disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                      aria-label="Send message"
                      data-testid="button-send"
                    >
                      <ArrowUp size={18} strokeWidth={2.5} />
                    </button>
                  )}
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
                      if (voiceOutput) cancelSpeech();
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
                private workspace · {recognitionAvailable ? 'voice input ready' : 'text input'} ·{' '}
                {!speechAvailable
                  ? 'speech unavailable'
                  : availableVoiceLanguages.includes(language)
                    ? 'speech ready'
                    : 'speech fallback'}
              </div>
            </div>
          </div>
        </main>
      </div>
      {memoryOpen && <MemoryPanel onClose={() => setMemoryOpen(false)} onNotice={setNotice} />}
      {workspaceOpen && <WorkspacePanel onClose={() => setWorkspaceOpen(false)} />}
      {bylawsOpen && <BylawsPanel onClose={() => setBylawsOpen(false)} />}
      {integrationsOpen && <IntegrationsPanel onClose={() => setIntegrationsOpen(false)} onNotice={setNotice} />}
      {browserOpen && <BrowserPanel onClose={() => setBrowserOpen(false)} />}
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
