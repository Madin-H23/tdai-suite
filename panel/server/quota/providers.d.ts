// providers/*.mjs 系 quota-tool 迁入的零依赖纯 JS 适配器（不参与严格类型检查），
// 形状以 quota-tool 仓库同名文件为准：{ id, name, fields, query(creds) }
declare module "*/providers/index.mjs" {
  export interface QuotaField {
    key: string;
    label: string;
    type: string;
    placeholder?: string;
    required?: boolean;
    options?: Array<{ value: string; label: string }>;
  }
  export interface QuotaProvider {
    id: string;
    name: string;
    fields: QuotaField[];
    query: (creds: Record<string, string>) => Promise<Record<string, unknown>>;
  }
  export function list(): Array<{ id: string; name: string; fields: QuotaField[] }>;
  export function run(id: string, creds: Record<string, string>): Promise<Record<string, unknown>>;
}

// 阶跃星辰适配器单独声明（2026-11-11 需求②）：测试直引 default 导出
declare module "*/providers/stepfun.mjs" {
  interface StepfunQuotaField {
    key: string;
    label: string;
    type: string;
    placeholder?: string;
    required?: boolean;
    help?: string;
  }
  interface StepfunQuotaProvider {
    id: string;
    name: string;
    fields: StepfunQuotaField[];
    query: (creds: Record<string, string>) => Promise<Record<string, unknown>>;
  }
  const stepfun: StepfunQuotaProvider;
  export default stepfun;
}

// util.mjs 声明（测试 mock 需要）
declare module "*/providers/util.mjs" {
  export interface RequestOpts {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    timeout?: number;
    raw?: boolean;
  }
  export function request(url: string, opts?: RequestOpts): Promise<unknown>;
  export const pad: (n: number) => string;
  export const fmtDateTime: (d: Date) => string;
}
