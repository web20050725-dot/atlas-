import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { CheckCircle2, ClipboardList, Loader2, Lock } from 'lucide-react';
import { Button, FormField, Input, Select, Switch, Textarea } from '@atlas/ui-web';
import { Card, CardContent } from '@/components/ui/card';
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

const UNSUPPORTED_PUBLIC_TYPES = new Set(['image', 'file', 'signature']);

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
      /* 解除死锁：公开表单不支持直接上传的附件/签名字段，跳过前端必填拦截 */
      if (!field.required || UNSUPPORTED_PUBLIC_TYPES.has(field.type)) continue;
      const value = values[field.code];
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
      <div className="flex min-h-screen items-center justify-center text-sm text-ink-3">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> 正在加载表单…
      </div>
    );
  }

  if (config.isError || !config.data) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <Card className="w-full max-w-md">
          <CardContent className="p-6 text-center">
            <ClipboardList className="mx-auto h-8 w-8 text-ink-3" />
            <h1 className="mt-3 text-[15px] font-semibold text-ink">表单暂不可用</h1>
            <p className="mt-1.5 text-sm leading-6 text-ink-2">
              {config.error instanceof Error ? config.error.message : '该公开表单不存在、已停用或已过期。'}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const form = config.data;

  if (result) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <Card className="w-full max-w-md">
          <CardContent className="p-8 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-success" />
            <h1 className="mt-3 text-lg font-semibold text-ink">{result.message}</h1>
            <p className="num mt-2 text-xs text-ink-3">提交编号：{result.recordId}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen justify-center px-4 py-8 sm:py-12">
      <Card className="h-fit w-full max-w-xl">
        <CardContent className="p-6 sm:p-8">
          <header className="border-b border-line pb-4">
            <div className="mb-3 flex items-center gap-2">
              <span className="grid h-7 w-7 place-items-center rounded-full bg-primary text-xs font-bold text-white">
                A
              </span>
              <span className="text-xs font-medium text-ink-3">Atlas 外部填报表单</span>
            </div>
            <h1 className="text-[22px] font-bold tracking-tight text-ink">{form.name}</h1>
            {form.description && (
              <p className="mt-1.5 whitespace-pre-wrap text-sm leading-6 text-ink-2">{form.description}</p>
            )}
            {form.remaining !== null && (
              <p className="num mt-2 text-xs text-ink-3">剩余可提交次数：{form.remaining}</p>
            )}
          </header>

          <form
            className="mt-5 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              handleSubmit();
            }}
          >
            {form.fields.map((field) => {
              const value = values[field.code];
              if (field.type === 'textarea') {
                return (
                  <FormField
                    key={field.code}
                    label={field.name}
                    required={field.required}
                    hint={field.description}
                  >
                    <Textarea
                      rows={4}
                      value={typeof value === 'string' ? value : ''}
                      placeholder={field.placeholder}
                      onChange={(e) => setValue(field.code, e.target.value)}
                    />
                  </FormField>
                );
              }
              if (field.type === 'select' && field.options) {
                return (
                  <FormField
                    key={field.code}
                    label={field.name}
                    required={field.required}
                    hint={field.description}
                  >
                    <Select
                      value={typeof value === 'string' ? value : ''}
                      onChange={(e) => setValue(field.code, e.target.value)}
                    >
                      <option value="">请选择</option>
                      {field.options.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                );
              }
              if (field.type === 'multi_select' && field.options) {
                const selected = Array.isArray(value) ? (value as string[]) : [];
                return (
                  <FormField
                    key={field.code}
                    label={field.name}
                    required={field.required}
                    hint={field.description}
                  >
                    <div className="flex flex-wrap gap-2">
                      {field.options.map((option) => {
                        const checked = selected.includes(option.value);
                        return (
                          <button
                            key={option.value}
                            type="button"
                            onClick={() =>
                              setValue(
                                field.code,
                                checked
                                  ? selected.filter((item) => item !== option.value)
                                  : [...selected, option.value],
                              )
                            }
                            className={`rounded-control border px-3 py-1.5 text-[13px] transition ${
                              checked
                                ? 'border-primary bg-primary/10 font-medium text-primary'
                                : 'border-line bg-surface text-ink-2 hover:bg-muted'
                            }`}
                          >
                            {option.label}
                          </button>
                        );
                      })}
                    </div>
                  </FormField>
                );
              }
              if (field.type === 'boolean') {
                return (
                  <div
                    key={field.code}
                    className="flex items-center justify-between rounded-xl border border-line bg-muted/40 px-3.5 py-2.5"
                  >
                    <span className="text-[13px] font-medium text-ink">
                      {field.name}
                      {field.required && <span className="ml-0.5 text-danger">*</span>}
                    </span>
                    <Switch checked={value === true} onChange={(checked) => setValue(field.code, checked)} />
                  </div>
                );
              }
              if (UNSUPPORTED_PUBLIC_TYPES.has(field.type)) {
                return (
                  <div key={field.code} className="rounded-xl border border-dashed border-line bg-muted/35 p-3.5">
                    <p className="text-[13px] font-medium text-ink">{field.name}</p>
                    <p className="mt-1 text-xs text-ink-3">
                      公开填报暂不支持上传附件或手写签名，可直接提交其余内容，后续由管理员补充。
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
                <FormField
                  key={field.code}
                  label={field.name}
                  required={field.required}
                  hint={field.description}
                >
                  <Input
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
                  />
                </FormField>
              );
            })}

            {form.passwordRequired && (
              <FormField label="访问口令" required>
                <div className="relative">
                  <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" />
                  <Input
                    type="password"
                    className="pl-9"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="请输入访问口令"
                  />
                </div>
              </FormField>
            )}

            {(clientError || submit.error) && (
              <p
                role="alert"
                className="rounded-control border border-danger/30 bg-danger/10 px-3.5 py-2 text-xs text-danger"
              >
                {clientError || (submit.error instanceof Error ? submit.error.message : '提交失败，请稍后重试')}
              </p>
            )}

            <Button type="submit" className="w-full" disabled={submit.isPending}>
              {submit.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              提交表单
            </Button>
            <p className="text-center text-xs text-ink-3">请如实填写，提交后将由企业管理员统一处理。</p>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
