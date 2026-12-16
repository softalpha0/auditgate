import Resolver from "@forge/resolver";
import type {
  AuditDetail,
  BitbucketSetup,
  BlockerOwners,
  BuildArtifactInput,
  CheckDeploymentInput,
  DeploymentCheck,
  AuditSummary,
  ChangeStatusInput,
  CheckChangeInput,
  CheckChangeResult,
  CreateAuditInput,
  PanelView,
  ReimportInput,
  ReportPreview,
  ReportUpload,
  Result,
  SignOffInput,
} from "../shared/contract";
import { RESOLVERS } from "../shared/contract";
import { deps } from "./deps";
import { JiraError, UserError, needsUserConsent } from "./ports";
import * as service from "./service";

interface Ctx {
  accountId?: string;
  cloudId?: string;
  siteUrl?: string;
  /** e.g. "ari:cloud:jira::site/<cloudId>". Fallback when cloudId is missing. */
  installContext?: string;
  extension?: {
    project?: { id?: string | number; key?: string };
    issue?: { id?: string | number; key?: string };
  };
}

/** Wraps a handler so the UI always gets { ok, data } or { ok: false, error } in plain words. */
async function run<T>(fn: () => Promise<T> | T): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (error) {
    if (needsUserConsent(error)) throw error; // Jira shows "Allow access".
    if (error instanceof UserError || error instanceof JiraError)
      return { ok: false, error: error.message };
    console.error("AuditGate resolver error", error);
    return {
      ok: false,
      error:
        "Something went wrong on our side. Try again, and if it keeps happening, check the app logs.",
    };
  }
}

function project(ctx: Ctx): { projectId: string; projectKey: string } {
  const id = ctx.extension?.project?.id;
  const key = ctx.extension?.project?.key;
  if (id === undefined || !key) throw new UserError("Open AuditGate from a Jira project.");
  return { projectId: String(id), projectKey: key };
}

function caller(ctx: Ctx): service.Caller {
  if (!ctx.accountId) throw new UserError("You need to be logged in to do this.");
  return { ...project(ctx), accountId: ctx.accountId };
}

function site(ctx: Ctx): { cloudId?: string; siteUrl?: string } {
  const cloudId = ctx.cloudId ?? ctx.installContext?.match(/site\/([0-9a-f-]{36})/)?.[1];
  return { ...(cloudId ? { cloudId } : {}), ...(ctx.siteUrl ? { siteUrl: ctx.siteUrl } : {}) };
}

function issueId(ctx: Ctx): string {
  const id = ctx.extension?.issue?.id;
  if (id === undefined) throw new UserError("Open this panel from a Jira issue.");
  return String(id);
}

const projectResolver = new Resolver()
  .define<ReportUpload, Result<ReportPreview>>(RESOLVERS.previewReport, ({ payload }) =>
    run(() => service.previewReport(payload)),
  )
  .define<CreateAuditInput, Result<AuditSummary>>(RESOLVERS.createAudit, ({ payload, context }) =>
    run(() => service.createAudit(deps, caller(context), payload)),
  )
  .define<ReimportInput, Result<AuditSummary>>(RESOLVERS.reimport, ({ payload, context }) =>
    run(() => service.reimport(deps, caller(context), payload)),
  )
  .define<void, Result<AuditSummary[]>>(RESOLVERS.listAudits, ({ context }) =>
    run(() => service.listAudits(deps, project(context).projectId)),
  )
  .define<{ auditId: string }, Result<AuditDetail>>(RESOLVERS.getAudit, ({ payload, context }) =>
    run(() => service.getAudit(deps, project(context).projectId, payload.auditId)),
  )
  .define<CheckChangeInput, Result<CheckChangeResult>>(
    RESOLVERS.checkChange,
    ({ payload, context }) =>
      run(() => service.checkChange(deps, project(context).projectId, payload)),
  )
  .define<void, Result<BitbucketSetup>>(RESOLVERS.bitbucketSetup, ({ context }) =>
    run(() => service.bitbucketSetup(deps, caller(context), site(context))),
  )
  .define<{ auditId: string }, Result<AuditSummary>>(RESOLVERS.signIssues, ({ payload, context }) =>
    run(() => service.signIssues(deps, caller(context), payload)),
  )
  .define<SignOffInput, Result<AuditDetail>>(RESOLVERS.signOffReview, ({ payload, context }) =>
    run(() => service.signOffReview(deps, caller(context), payload)),
  )
  .define<{ auditId: string }, Result<BlockerOwners>>(
    RESOLVERS.blockerOwners,
    ({ payload, context }) =>
      run(() => service.getBlockerOwners(deps, project(context).projectId, payload.auditId)),
  )
  .define<BuildArtifactInput, Result<AuditDetail>>(
    RESOLVERS.addBuildContracts,
    ({ payload, context }) => run(() => service.addBuildContracts(deps, caller(context), payload)),
  )
  .define<{ auditId: string; contract: string }, Result<AuditDetail>>(
    RESOLVERS.removeBuildContract,
    ({ payload, context }) =>
      run(() => service.removeBuildContract(deps, caller(context), payload)),
  )
  .define<CheckDeploymentInput, Result<DeploymentCheck>>(
    RESOLVERS.checkDeployment,
    ({ payload, context }) =>
      run(() => service.checkDeployment(deps, project(context).projectId, payload)),
  );

const panelResolver = new Resolver()
  .define<void, Result<PanelView | null>>(RESOLVERS.getPanel, ({ context }) =>
    run(() => service.getPanel(deps, issueId(context))),
  )
  .define<ChangeStatusInput, Result<PanelView>>(RESOLVERS.changeStatus, ({ payload, context }) =>
    run(() => {
      if (!context.accountId) throw new UserError("You need to be logged in to do this.");
      return service.changeStatus(deps, issueId(context), context.accountId, payload);
    }),
  );

export const projectPageHandler = projectResolver.getDefinitions();
export const issuePanelHandler = panelResolver.getDefinitions();
