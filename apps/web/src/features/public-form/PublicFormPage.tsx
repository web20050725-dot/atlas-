import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { CheckCircle2, ClipboardList, Loader2, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { http } from '@/lib/http';

interface PublicFormField {
  code: string;
  name: string;
  type: string;
  required: boolean;
  placeholder?: string;
  description?: string;
  options?: Array<{ value: string; label: string }>;
}

interface PublicFormConfig {
  name: string;
  description: string;
  fields: PublicFormField[];
  passwordRequired: boolean;
  remaining: number | null;
  expiresAt: string | null;
  submitMessage: string;
}

interface SubmitResult {
  recordId: string;
  message: string;
}

export default function PublicFormPage() {
  const params = useParams<{ shareKey: string }>();
  const shareKey = params.shareKey ?? '';
  const [password, setPassword] = useState('');
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [clientError, setClientError] = useState('');
  const [result, setResult] = useState<SubmitResult | null>(null);

  const config = useQuery({
    queryKey: ['public-form', shareKey],
    queryFn: () => http.get<PublicFormConfig>(`/public/forms/${shareKey}`),
    enabled: Boolean(shareKey),
    retry: false,
  });

  const submit = useMutation({
    mutationFn: () =>
      http.post<SubmitResult>(`/public/forms/${shareKey}/submit`, {
        ...(password ? { password } : {}),
        data: values,
      }),
    onSuccess: (data) => setResult(data),
  });

  const setValue = (code: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [code]: value }));
  };

  const handleSubmit = () => {
    if (!config.data || submit.isPending) return;
    setClientError('');
    if (config.data.passwordRequired && !password.trim()) {
      setClientError('请输入访问口令');
      return;
    }
    for (const field of config.data.fields) {
      const value = values[field.code];
      if (!field.required) continue;
      const empty =
        value === undefined ||
        value === null ||
        value === '' ||
        (Array.isArray(value) && value.length === 0);
      if (empty) {
        setClientError(`请填写「${field.name}」`);
        return;
      }
    }
    submit.mutate();
  };

  if (config.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas text-sm text-ink-3">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在加载表单…
      </div>
    );
  }

  if (config.isError || !config.data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas px-4">
        <div className="w-full max-w-md rounded-card border border-line bg-surface p-6 text-center">
          <ClipboardList className="mx-auto h-8 w-8 text-ink-3" />
          <h1 className="mt-3 text-base font-semibold text-ink">表单暂不可用</h1>
          <p className="mt-1 text-xs leading-5 text-ink-3">
            {config.error instanceof Error ? config.error.message : '该公开表单不存在、已停用或已过期。'}
          </p>
        </div>
      </div>
    );
  }

  const form = config.data;

  if (result) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas px-4">
        <div className="w-full max-w-md rounded-card border border-line bg-surface p-8 text-center shadow-sm">
          <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" />
          <h1 className="mt-3 text-lg font-semibold text-ink">{result.message}</h1>
          <p className="mt-2 text-xs text-ink-3">提交编号：{result.recordId}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen justify-center bg-canvas px-3 py-6 sm:py-10">
      <div className="w-full max-w-xl rounded-card border border-line bg-surface p-5 shadow-sm sm:p-7">
        <header className="border-b border-line pb-4">
          <h1 className="text-lg font-semibold text-ink">{form.name}</h1>
          {form.description && (
            <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-ink-3">{form.description}</p>
          )}
          {form.remaining !== null && (
            <p className="mt-2 text-[11px] text-ink-3">剩余可提交次数：{form.remaining}</p>
          )}
        </header>

        <div className="mt-5 space-y-4">
          {form.fields.map((field) => {
            const value = values[field.code];
            const inputClass =
              'w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-primary';
            if (field.type === 'textarea') {
              return (
                <label key={field.code} className="block">
                  <span className="mb-1 block text-xs font-medium text-ink">
                    {field.name}
                    {field.required && <span className="ml-0.5 text-danger">*</span>}
                  </span>
                  <textarea
                    rows={4}
                    value={typeof value === 'string' ? value : ''}
                    placeholder={field.placeholder}
                    onChange={(e) => setValue(field.code, e.target.value)}
                    className={inputClass}
                  />
                  {field.description && (
                    <span className="mt-1 block text-[11px] text-ink-3">{field.description}</span>
                  )}
                </label>
              );
            }
            if (field.type === 'select' && field.options) {
              return (
                <label key={field.code} className="block">
                  <span className="mb-1 block text-xs font-medium text-ink">
                    {field.name}
                    {field.required && <span className="ml-0.5 text-danger">*</span>}
                  </span>
                  <select
                    value={typeof value === 'string' ? value : ''}
                    onChange={(e) => setValue(field.code, e.target.value)}
                    className={inputClass}
                  >
                    <option value="">请选择</option>
                    {field.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              );
            }
            if (field.type === 'multi_select' && field.options) {
              const selected = Array.isArray(value) ? (value as string[]) : [];
              return (
                <fieldset key={field.code}>
                  <legend className="mb-1 text-xs font-medium text-ink">
                    {field.name}
                    {field.required && <span className="ml-0.5 text-danger">*</span>}
                  </legend>
                  <div className="flex flex-wrap gap-3">
                    {field.options.map((option) => (
                      <label key={option.value} className="flex items-center gap-1.5 text-sm text-ink">
                        <input
                          type="checkbox"
                          checked={selected.includes(option.value)}
                          onChange={(e) =>
                            setValue(
                              field.code,
                              e.target.checked
                                ? [...selected, option.value]
                                : selected.filter((item) => item !== option.value),
                            )
                          }
                        />
                        {option.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              );
            }
            if (field.type === 'boolean') {
              return (
                <label key={field.code} className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={value === true}
                    onChange={(e) => setValue(field.code, e.target.checked)}
                  />
                  {field.name}
                  {field.required && <span className="text-danger">*</span>}
                </label>
              );
            }
            if (field.type === 'image' || field.type === 'file' || field.type === 'signature') {
              return (
                <div key={field.code} className="rounded-control border border-dashed border-line p-3">
                  <p className="text-xs font-medium text-ink">{field.name}</p>
                  <p className="mt-1 text-[11px] text-ink-3">
                    附件类字段请在桌面端或联系管理员录入，当前公开表单仅支持填写文本与数值。
                  </p>
                </div>
              );
            }
            const inputType =
              field.type === 'number' || field.type === 'money' || field.type === 'percent'
                ? 'number'
                : field.type === 'date'
                  ? 'date'
                  : field.type === 'datetime'
                    ? 'datetime-local'
                    : 'text';
            return (
              <label key={field.code} className="block">
                <span className="mb-1 block text-xs font-medium text-ink">
                  {field.name}
                  {field.required && <span className="ml-0.5 text-danger">*</span>}
                </span>
                <input
                  type={inputType}
                  value={typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
                  placeholder={field.placeholder}
                  onChange={(e) =>
                    setValue(
                      field.code,
                      inputType === 'number' && e.target.value !== ''
                        ? Number(e.target.value)
                        : e.target.value,
                    )
                  }
                  className={inputClass}
                />
                {field.description && (
                  <span className="mt-1 block text-[11px] text-ink-3">{field.description}</span>
                )}
              </label>
            );
          })}

          {form.passwordRequired && (
            <label className="block">
              <span className="mb-1 flex items-center gap-1 text-xs font-medium text-ink">
                <Lock className="h-3.5 w-3.5" /> 访问口令
                <span className="text-danger">*</span>
              </span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="请输入访问口令"
                className="w-full rounded-control border border-line bg-surface px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-primary"
              />
            </label>
          )}

          {(clientError || submit.error) && (
            <p className="rounded-control border border-warning/40 bg-warning/5 px-3 py-2 text-xs text-ink">
              {clientError || (submit.error instanceof Error ? submit.error.message : '提交失败，请稍后重试')}
            </p>
          )}

          <Button className="w-full" disabled={submit.isPending} onClick={handleSubmit}>
            {submit.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            提交
          </Button>
          <p className="text-center text-[10px] text-ink-3">请如实填写，提交后将由企业管理员处理。</p>
        </div>
      </div>
    </div>
  );
}