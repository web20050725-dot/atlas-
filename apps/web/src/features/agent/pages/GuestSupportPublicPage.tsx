import { useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { BookOpen, Headphones, Loader2, Send, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { guestPublicApi, type GuestPublicCitation, type GuestPublicImage } from '@/features/agent/api';
import { getGuestVisitorId } from '@/stores/agent';
import { cn } from '@/lib/utils';

interface PublicMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: GuestPublicCitation[];
  images?: GuestPublicImage[];
  error?: boolean;
}

export default function GuestSupportPublicPage() {
  const params = useParams<{ shareKey: string }>();
  const shareKey = params.shareKey ?? '';
  const [messages, setMessages] = useState<PublicMessage[]>([]);
  const [input, setInput] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  const config = useQuery({
    queryKey: ['guest-support-public', shareKey],
    queryFn: () => guestPublicApi.config(shareKey),
    enabled: Boolean(shareKey),
    retry: false,
  });

  const ask = useMutation({
    mutationFn: (question: string) =>
      guestPublicApi.ask(shareKey, { question, visitorId: getGuestVisitorId() }),
    onSuccess: (result) => {
      setMessages((prev) => [
        ...prev,
        {
          id: `assistant-${Date.now()}`,
          role: 'assistant',
          content: result.answer,
          citations: result.citations,
          images: result.images ?? [],
        },
      ]);
      window.setTimeout(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
      }, 0);
    },
    onError: (error: Error) => {
      setMessages((prev) => [
        ...prev,
        {
          id: `error-${Date.now()}`,
          role: 'assistant',
          content: error.message,
          error: true,
        },
      ]);
      window.setTimeout(() => {
        scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
      }, 0);
    },
  });

  const submit = () => {
    const question = input.trim();
    if (!question || ask.isPending || !config.data) return;
    setMessages((prev) => [...prev, { id: `user-${Date.now()}`, role: 'user', content: question }]);
    setInput('');
    ask.mutate(question);
  };

  if (config.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas text-sm text-ink-3">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在连接在线客服…
      </div>
    );
  }

  if (config.isError || !config.data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas px-4">
        <div className="w-full max-w-md rounded-card border border-line bg-surface p-6 text-center">
          <Headphones className="mx-auto h-8 w-8 text-ink-3" />
          <h1 className="mt-3 text-base font-semibold text-ink">客服暂不可用</h1>
          <p className="mt-1 text-xs leading-5 text-ink-3">
            {config.error instanceof Error ? config.error.message : '该访客客服不存在或已关闭。'}
          </p>
        </div>
      </div>
    );
  }

  const service = config.data;

  return (
    <div className="flex min-h-screen justify-center bg-canvas px-3 py-6 sm:py-10">
      <div className="flex h-[min(760px,calc(100vh-3rem))] w-full max-w-2xl flex-col overflow-hidden rounded-card border border-line bg-surface shadow-sm">
        <header className="flex items-center gap-3 border-b border-line px-4 py-3">
          <span className="grid h-9 w-9 place-items-center rounded-full bg-primary text-primary-foreground">
            <Headphones className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-sm font-semibold text-ink">{service.title}</h1>
            <p className="flex items-center gap-1 text-[11px] text-ink-3">
              <ShieldCheck className="h-3 w-3" /> 公开资料 AI 客服 · 免登录
            </p>
          </div>
        </header>

        <div ref={scrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-canvas/60 p-4">
          <div className="max-w-[88%] rounded-card border border-line bg-surface px-3 py-2 text-sm leading-6 text-ink">
            {service.welcome}
          </div>
          {messages.map((message) => (
            <div
              key={message.id}
              className={cn('flex', message.role === 'user' ? 'justify-end' : 'justify-start')}
            >
              <div
                className={cn(
                  'max-w-[88%] rounded-card px-3 py-2 text-sm leading-6',
                  message.role === 'user'
                    ? 'bg-primary text-primary-foreground'
                    : message.error
                      ? 'border border-warning/40 bg-warning/5 text-ink'
                      : 'border border-line bg-surface text-ink',
                )}
              >
                <p className="whitespace-pre-wrap break-words">{message.content}</p>
                {message.images && message.images.length > 0 && (
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {message.images.map((image, index) => (
                      <a
                        key={`${image.url}-${index}`}
                        href={image.url}
                        target="_blank"
                        rel="noreferrer"
                        className="overflow-hidden rounded-control border border-line/70 bg-surface"
                      >
                        <img
                          src={image.url}
                          alt={image.alt ?? image.title}
                          className="max-h-36 w-full object-contain"
                          loading="lazy"
                        />
                        <span className="block truncate px-2 py-1 text-[10px] text-ink-3">
                          {image.title}
                          {image.sectionTitle ? ` · ${image.sectionTitle}` : ''}
                        </span>
                      </a>
                    ))}
                  </div>
                )}
                {message.citations && message.citations.length > 0 && (
                  <div className="mt-2 space-y-1 border-t border-line/70 pt-1.5">
                    {message.citations.map((citation) => (
                      <p key={`${citation.docId}-${citation.index}`} className="text-[11px] text-ink-3">
                        <BookOpen className="mr-1 inline h-3 w-3" />
                        [{citation.index}] {citation.title}
                        {citation.sectionTitle ? ` · ${citation.sectionTitle}` : ''}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
          {ask.isPending && (
            <div className="flex items-center gap-2 text-xs text-ink-3">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> 客服正在查阅公开资料…
            </div>
          )}
        </div>

        <footer className="border-t border-line p-3">
          <div className="flex items-end gap-2">
            <textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  submit();
                }
              }}
              rows={2}
              maxLength={500}
              placeholder="请输入您想咨询的问题，Enter 发送"
              className="min-h-[44px] flex-1 resize-none rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-primary"
            />
            <Button aria-label="发送问题" disabled={!input.trim() || ask.isPending} onClick={submit}>
              <Send className="h-4 w-4" />
            </Button>
          </div>
          <p className="mt-1.5 text-[10px] text-ink-3">
            回答仅基于企业公开资料生成，请勿提交个人敏感信息。
          </p>
        </footer>
      </div>
    </div>
  );
}