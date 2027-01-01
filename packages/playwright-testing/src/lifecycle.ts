export type Disposal = () => void | Promise<void>;
export type Scope = 'worker' | 'test';
export type CleanupIssue = Readonly<{ resource: string; code: 'cleanup-failed' }>;
export type CleanupReporter = (issue: CleanupIssue) => void | Promise<void>;

export function safeKey(value: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) {
    throw new Error('Expected a short, lowercase isolated resource key');
  }
  return value;
}

export class ResourceRegistry {
  readonly scope: Scope;
  #stack: Array<{ resource: string; dispose: Disposal }> = [];
  #report?: CleanupReporter;
  #closing?: Promise<readonly CleanupIssue[]>;

  constructor(scope: Scope, report?: CleanupReporter) {
    this.scope = scope;
    this.#report = report;
  }

  register(resource: string, dispose: Disposal): void {
    if (this.#closing) throw new Error('Cannot register after cleanup has begun');
    this.#stack.push({ resource: safeKey(resource), dispose });
  }

  dispose(): Promise<readonly CleanupIssue[]> {
    this.#closing ??= Promise.resolve().then(async () => {
      const issues: CleanupIssue[] = [];
      for (const { resource, dispose } of this.#stack.splice(0).reverse()) {
        try {
          await dispose();
        } catch {
          const issue = Object.freeze({ resource, code: 'cleanup-failed' as const });
          issues.push(issue);
          try {
            await this.#report?.(issue);
          } catch {
            /* reporting never interrupts disposal */
          }
        }
      }
      return Object.freeze(issues);
    });
    return this.#closing;
  }
}

export async function withResources<T>(
  scope: Scope,
  run: (registry: ResourceRegistry) => Promise<T>,
  report: CleanupReporter = (issue) =>
    process.emitWarning(`Cleanup failed for isolated resource ${issue.resource}`, { code: 'E2E_CLEANUP' }),
): Promise<T> {
  const registry = new ResourceRegistry(scope, report);
  let result: T;
  try {
    result = await run(registry);
  } catch (failure) {
    await registry.dispose();
    throw failure;
  }
  const issues = await registry.dispose();
  if (issues.length) throw new Error(`Cleanup failed for ${issues.length} isolated resource(s)`);
  return result;
}
