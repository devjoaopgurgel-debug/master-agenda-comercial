import { z } from 'zod';
import {
  requireIsolatedMcpSimulation,
  subscriberCompany,
} from './mcp-subscriber-simulation';

const stableId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const name = z
  .string()
  .transform((value) => value.trim().slice(0, 160) || null);
// The catalog's assigned_to is optional. Missing is incomplete evidence;
// explicit null is a confirmed absence of an assigned responsible.
const subscriber = z
  .object({
    id: stableId,
    full_name: name,
    is_case_opened: z.boolean(),
    assigned_to: z.object({ id: stableId }).nullable(),
  })
  .transform((row) => ({
    id: row.id,
    displayName: row.full_name,
    open: row.is_case_opened,
    responsibleId: row.assigned_to?.id ?? null,
  }));
const manager = z
  .object({
    id: stableId,
    full_name: name,
    is_active: z.boolean(),
    can_receive_chats: z.boolean(),
    permissions: z.object({ live_chat: z.boolean() }),
  })
  .transform((row) => ({
    id: row.id,
    name: row.full_name,
    eligible:
      row.is_active && row.can_receive_chats && row.permissions.live_chat,
  }));
const pageOf = <T extends z.ZodType>(schema: T) =>
  z.object({
    count: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    next: z.string().max(4096).nullable(),
    results: z.array(schema).max(30),
  });

export type SubscriberObservation = z.infer<typeof subscriber>;
export type ManagerObservation = z.infer<typeof manager>;
export type CommercialFixtureTool =
  | 'search_subscribers'
  | 'get_subscriber'
  | 'list_managers';
type SearchInput = {
  company_id: 210917;
  page: number;
  page_size: 30;
  assigned_manager_id: number;
  case: 'open';
};
type DetailInput = { company_id: 210917; subscriber_id: number };
type DirectoryInput = { company_id: 210917; page: number; page_size: 30 };
type ToolInput = SearchInput | DetailInput | DirectoryInput;
export type CommercialMcpFixture = {
  companyId: number;
  access: 'read' | 'write';
  invoke: (tool: CommercialFixtureTool, input: ToolInput) => unknown;
};

export class CommercialSource {
  constructor(
    private readonly fixture: CommercialMcpFixture,
    private readonly timeoutMs = 4_500,
    private readonly authorize: () => void,
  ) {}

  assertContext() {
    this.authorize();
    if (
      this.fixture.companyId !== subscriberCompany ||
      this.fixture.access !== 'read'
    )
      throw new Error('Contexto de origem incompatível.');
  }

  private async project<T extends z.ZodType>(
    tool: CommercialFixtureTool,
    input: ToolInput,
    schema: T,
    remainingMs = this.timeoutMs,
  ) {
    this.assertContext();
    const timeout = Math.floor(Math.min(this.timeoutMs, remainingMs));
    if (!Number.isFinite(timeout) || timeout <= 0) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.fixture.invoke(tool, input)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Timeout')), timeout);
        }),
      ]);
      const parsed = schema.safeParse(result);
      return parsed.success ? (parsed.data as z.infer<T>) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async search(page: number, managerId: number, remainingMs?: number) {
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10000 ||
      !stableId.safeParse(managerId).success
    )
      return null;
    const reply = await this.project(
      'search_subscribers',
      {
        company_id: subscriberCompany,
        page,
        page_size: 30,
        assigned_manager_id: managerId,
        case: 'open',
      },
      pageOf(subscriber),
      remainingMs,
    );
    // Do not trust a filtered page whose result conflicts with its filter.
    if (
      !reply ||
      reply.results.some(
        (row) => !row.open || row.responsibleId !== managerId,
      ) ||
      (reply.next !== null && reply.results.length === 0) ||
      reply.results.length > reply.count ||
      (reply.next === null && reply.count > page * 30)
    )
      return null;
    return { rows: reply.results, hasNext: reply.next !== null };
  }

  async detail(id: number, remainingMs?: number) {
    if (!stableId.safeParse(id).success) return null;
    const row = await this.project(
      'get_subscriber',
      { company_id: subscriberCompany, subscriber_id: id },
      subscriber,
      remainingMs,
    );
    return row?.id === id ? row : null;
  }

  async managers(page: number) {
    if (!Number.isInteger(page) || page < 1 || page > 10000) return null;
    const reply = await this.project(
      'list_managers',
      { company_id: subscriberCompany, page, page_size: 30 },
      pageOf(manager),
    );
    if (
      !reply ||
      (reply.next !== null && reply.results.length === 0) ||
      reply.results.length > reply.count ||
      (reply.next === null && reply.count > page * 30)
    )
      return null;
    return { rows: reply.results, hasNext: reply.next !== null };
  }
}

export class SimulatedCommercialSource extends CommercialSource {
  constructor(fixture: CommercialMcpFixture, timeoutMs = 4_500) {
    super(fixture, timeoutMs, requireIsolatedMcpSimulation);
  }
}
