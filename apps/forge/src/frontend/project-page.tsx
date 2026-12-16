import React, { useCallback, useEffect, useState } from "react";
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  Checkbox,
  Code,
  DynamicTable,
  ErrorMessage,
  FilePicker,
  Heading,
  HelperMessage,
  Inline,
  Label,
  Link,
  LoadingButton,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
  Toggle,
  xcss,
} from "@forge/react";
import { SEVERITIES, type CodeHost, type Severity } from "@auditgate/core";
import type {
  AuditDetail,
  AuditSummary,
  BitbucketSetup,
  BlockerOwners,
  BuildView,
  CheckChangeResult,
  CreateAuditInput,
  DeploymentCheck,
  ImportStatus,
  ReportPreview,
  ReportUpload,
} from "../shared/contract";
import { RESOLVERS } from "../shared/contract";
import { call } from "./api";
import { readArtifactFile, type PickedContract, type PickedFile } from "./artifact";
import { SeverityLozenge, StatusLozenge, formatDate, plural, shortSha } from "./labels";

type View =
  { name: "list" } | { name: "new" } | { name: "audit"; id: string } | { name: "bitbucket" };

const card = xcss({
  padding: "space.200",
  borderColor: "color.border",
  borderWidth: "border.width",
  borderStyle: "solid",
  borderRadius: "radius.medium",
});

const SeverityCounts = ({ counts }: { counts: Partial<Record<Severity, number>> }) => (
  <Inline space="space.100" shouldWrap>
    {SEVERITIES.filter((s) => counts[s]).map((s) => (
      <Inline key={s} space="space.050" alignBlock="center">
        <SeverityLozenge severity={s} />
        <Badge>{counts[s] ?? 0}</Badge>
      </Inline>
    ))}
  </Inline>
);

const GateMessage = ({ gate }: { gate: AuditSummary["gate"] }) => (
  <SectionMessage
    appearance={gate.pass ? "success" : "error"}
    title={gate.pass ? "Release gate: clear" : "Release gate: blocked"}
  >
    <Text>{gate.message}</Text>
  </SectionMessage>
);

/**
 * "Who can unblock this release": each blocking finding's Jira assignee, grouped by the teams
 * Teamwork Graph has for them. Loads after the audit, so a slow graph never delays the page.
 */
const BlockerOwnersCard = ({ auditId }: { auditId: string }) => {
  const [owners, setOwners] = useState<BlockerOwners>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    call<BlockerOwners>(RESOLVERS.blockerOwners, { auditId }).then((r) => {
      if (cancelled) return;
      if (r.ok) setOwners(r.data);
      else setError(r.error);
    });
    return () => {
      cancelled = true;
    };
  }, [auditId]);

  if (error) return <Text color="color.text.subtlest">Couldn't load owners: {error}</Text>;
  if (!owners) return <Spinner size="small" label="Finding who owns the blockers" />;
  if (owners.owners.length === 0) return null;

  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Heading as="h3" size="small">
          Who can unblock this release
        </Heading>
        {owners.byTeam.length ? (
          <Stack space="space.050">
            {owners.byTeam.map((g) => (
              <Inline key={g.team} space="space.100" alignBlock="center" shouldWrap>
                <Text weight="semibold">{g.team}</Text>
                <Text>{g.findings.join(", ")}</Text>
              </Inline>
            ))}
            {owners.otherTeams ? (
              <Text color="color.text.subtlest">And {plural(owners.otherTeams, "more team")}.</Text>
            ) : null}
          </Stack>
        ) : null}
        <Stack space="space.050">
          {owners.owners.map((o) => (
            <Inline key={o.findingId} space="space.100" alignBlock="center" shouldWrap>
              <Code>{o.findingId}</Code>
              <SeverityLozenge severity={o.severity} />
              {o.jiraKey ? <Link href={`/browse/${o.jiraKey}`}>{o.jiraKey}</Link> : null}
              <Text>{o.owner ?? "Unassigned"}</Text>
              {o.teams.length ? (
                <Text color="color.text.subtlest">
                  {o.teams.join(", ")}
                  {o.otherTeams ? `, and ${plural(o.otherTeams, "more team")}` : ""}
                </Text>
              ) : null}
            </Inline>
          ))}
        </Stack>
        <Text size="small" color="color.text.subtlest">
          Owners are Jira assignees. Teams come from Teamwork Graph.
          {owners.note ? ` ${owners.note}` : ""}
        </Text>
      </Stack>
    </Box>
  );
};

const ImportMessage = ({ status }: { status: ImportStatus }) => {
  if (status.state === "queued" || status.state === "running") {
    return (
      <SectionMessage appearance="information" title="Creating Jira issues">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" label="Importing" />
          <Text>
            {status.state === "queued"
              ? "Waiting to start."
              : `${status.created + status.updated} of ${status.total} done.`}
          </Text>
        </Inline>
      </SectionMessage>
    );
  }
  if (status.state === "failed") {
    return (
      <SectionMessage appearance="warning" title="The import didn't finish cleanly">
        <Stack space="space.050">
          {(status.messages || []).map((m, i) => (
            <Text key={i}>{m}</Text>
          ))}
          <Text>
            Re-import the same report to retry. Issues that already exist won't be duplicated.
          </Text>
        </Stack>
      </SectionMessage>
    );
  }
  return null;
};

// ---------- List ----------

const AuditList = ({
  open,
  create,
  connect,
}: {
  open: (id: string) => void;
  create: () => void;
  connect: () => void;
}) => {
  const [audits, setAudits] = useState<AuditSummary[] | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    call<AuditSummary[]>(RESOLVERS.listAudits).then((r) =>
      r.ok ? setAudits(r.data) : setError(r.error),
    );
  }, []);

  if (error)
    return (
      <SectionMessage appearance="error" title="Couldn't load audits">
        <Text>{error}</Text>
      </SectionMessage>
    );
  if (!audits) return <Spinner label="Loading audits" />;

  if (audits.length === 0) {
    return (
      <Box xcss={card}>
        <Stack space="space.150" alignInline="start">
          <Heading as="h2" size="medium">
            No audits in this project yet
          </Heading>
          <Text>
            Upload a Slither or Aderyn JSON file, or a Markdown audit report. Each finding becomes a
            Jira issue, and AuditGate keeps track of the commit the auditor reviewed.
          </Text>
          <Button appearance="primary" onClick={create}>
            New audit
          </Button>
        </Stack>
      </Box>
    );
  }

  const head = {
    cells: [
      { key: "name", content: "Audit", isSortable: true },
      { key: "commit", content: "Audited commit" },
      { key: "findings", content: "Findings" },
      { key: "gate", content: "Gate" },
      { key: "created", content: "Created", isSortable: true },
    ],
  };
  const rows = audits.map((a) => ({
    key: a.id,
    cells: [
      {
        key: a.name,
        content: (
          <Stack space="space.025" alignInline="start">
            <LoadingButton appearance="link" spacing="none" onClick={() => open(a.id)}>
              {a.name}
            </LoadingButton>
            <Text size="small" color="color.text.subtlest">{`${a.auditor} · ${a.repo}`}</Text>
          </Stack>
        ),
      },
      { key: "commit", content: <Code>{shortSha(a.auditedCommit)}</Code> },
      { key: "findings", content: <SeverityCounts counts={a.bySeverity} /> },
      {
        key: "gate",
        content:
          a.import.state === "done" || a.import.state === "failed" ? (
            <Text color={a.gate.pass ? "color.text.success" : "color.text.danger"}>
              {a.gate.pass ? "Clear" : "Blocked"}
            </Text>
          ) : (
            <Text color="color.text.subtlest">Importing</Text>
          ),
      },
      { key: a.createdAt, content: <Text>{formatDate(a.createdAt)}</Text> },
    ],
  }));

  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center">
        <Text>{plural(audits.length, "audit")}</Text>
        <Inline space="space.100">
          <Button onClick={connect}>Connect Bitbucket</Button>
          <Button appearance="primary" onClick={create}>
            New audit
          </Button>
        </Inline>
      </Inline>
      <DynamicTable head={head} rows={rows} label="Audits" />
    </Stack>
  );
};

// ---------- Report upload (shared by New audit and Re-import) ----------

const ReportInput = ({ onReport }: { onReport: (report: ReportUpload | undefined) => void }) => {
  const [paste, setPaste] = useState(false);
  return (
    <Stack space="space.100">
      {paste ? (
        <Stack space="space.050">
          <Label labelFor="report-text">Report contents</Label>
          <TextArea
            id="report-text"
            minimumRows={8}
            isMonospaced
            placeholder="Paste Slither JSON, Aderyn JSON or a Markdown report"
            onChange={(e) => {
              const text = String(
                (e as unknown as { target?: { value?: string } }).target?.value ?? "",
              );
              onReport(text.trim() ? { fileName: "pasted", data: text } : undefined);
            }}
          />
        </Stack>
      ) : (
        <FilePicker
          label="Report file"
          description="Slither JSON (--json), Aderyn JSON (-o report.json) or a Markdown report in the AuditGate template format. Up to 350 KB."
          onChange={(files) => {
            const file = (files || [])[0];
            onReport(file ? { fileName: file.name, data: file.data } : undefined);
          }}
        />
      )}
      <Button
        appearance="subtle"
        spacing="compact"
        onClick={() => {
          setPaste(!paste);
          onReport(undefined);
        }}
      >
        {paste ? "Upload a file instead" : "Paste the report instead"}
      </Button>
    </Stack>
  );
};

const PreviewMessage = ({ preview }: { preview: ReportPreview }) => (
  <SectionMessage
    appearance={preview.warnings.length ? "warning" : "success"}
    title={`${plural(preview.total, "finding")} found (${preview.format === "markdown" ? "Markdown report" : preview.format === "slither" ? "Slither" : "Aderyn"})`}
  >
    <Stack space="space.100">
      <SeverityCounts counts={preview.bySeverity} />
      {(preview.warnings || []).slice(0, 8).map((w, i) => (
        <Text key={i}>{w}</Text>
      ))}
      {preview.warnings.length > 8 ? (
        <Text>{`…and ${preview.warnings.length - 8} more warnings.`}</Text>
      ) : null}
    </Stack>
  </SectionMessage>
);

// ---------- New audit ----------

const HOSTS: { label: string; value: CodeHost }[] = [
  { label: "Bitbucket", value: "bitbucket" },
  { label: "GitHub", value: "github" },
  { label: "GitLab", value: "gitlab" },
];

const WORKSPACE_LABEL: Record<CodeHost, string> = {
  bitbucket: "Bitbucket workspace",
  github: "GitHub owner",
  gitlab: "GitLab group",
};

interface FormState {
  name: string;
  auditor: string;
  host: CodeHost;
  workspace: string;
  repoSlug: string;
  auditedCommit: string;
  scope: string;
  blockOnUnreviewedChanges: boolean;
}

const Field = ({
  id,
  label,
  helper,
  value,
  placeholder,
  onChange,
  monospace,
}: {
  id: string;
  label: string;
  helper?: string;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
  monospace?: boolean;
}) => (
  <Stack space="space.050">
    <Label labelFor={id}>{label}</Label>
    <Textfield
      id={id}
      value={value}
      placeholder={placeholder ?? ""}
      isMonospaced={Boolean(monospace)}
      onChange={(e) =>
        onChange(String((e as unknown as { target?: { value?: string } }).target?.value ?? ""))
      }
    />
    {helper ? <HelperMessage>{helper}</HelperMessage> : null}
  </Stack>
);

const NewAudit = ({ done, cancel }: { done: (id: string) => void; cancel: () => void }) => {
  const [form, setForm] = useState<FormState>({
    name: "",
    auditor: "",
    host: "bitbucket",
    workspace: "",
    repoSlug: "",
    auditedCommit: "",
    scope: "",
    blockOnUnreviewedChanges: true,
  });
  const [report, setReport] = useState<ReportUpload>();
  const [preview, setPreview] = useState<ReportPreview>();
  const [previewError, setPreviewError] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const set = useCallback(
    (key: keyof FormState) => (value: string) => setForm((f) => ({ ...f, [key]: value })),
    [],
  );

  const onReport = useCallback(async (upload: ReportUpload | undefined) => {
    setReport(upload);
    setPreview(undefined);
    setPreviewError(undefined);
    if (!upload) return;
    const r = await call<ReportPreview>(RESOLVERS.previewReport, upload);
    if (!r.ok) return setPreviewError(r.error);
    setPreview(r.data);
    // Fill empty fields from the report header. Never overwrite what the user typed.
    setForm((f) => ({
      ...f,
      name: f.name || r.data.meta.name || "",
      auditor: f.auditor || r.data.meta.auditor || "",
      auditedCommit: f.auditedCommit || r.data.meta.commit || "",
      scope: f.scope || (r.data.meta.scope ?? r.data.files).join("\n"),
    }));
  }, []);

  const submit = async () => {
    if (!report) return setError("Choose a report file or paste the report first.");
    setSaving(true);
    setError(undefined);
    const input: CreateAuditInput = {
      name: form.name,
      auditor: form.auditor,
      host: form.host,
      workspace: form.workspace,
      repoSlug: form.repoSlug,
      auditedCommit: form.auditedCommit,
      scope: form.scope
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
      report,
      blockOnUnreviewedChanges: form.blockOnUnreviewedChanges,
    };
    const r = await call<AuditSummary>(RESOLVERS.createAudit, input);
    setSaving(false);
    if (r.ok) done(r.data.id);
    else setError(r.error);
  };

  return (
    <Stack space="space.300">
      <Inline spread="space-between" alignBlock="center">
        <Heading as="h2" size="medium">
          New audit
        </Heading>
        <Button appearance="subtle" onClick={cancel}>
          Back to audits
        </Button>
      </Inline>

      <Box xcss={card}>
        <Stack space="space.200">
          <Heading as="h3" size="small">
            1. The report
          </Heading>
          <ReportInput onReport={onReport} />
          {previewError ? (
            <SectionMessage appearance="error" title="AuditGate can't read this report">
              <Text>{previewError}</Text>
            </SectionMessage>
          ) : null}
          {preview ? <PreviewMessage preview={preview} /> : null}
        </Stack>
      </Box>

      <Box xcss={card}>
        <Stack space="space.200">
          <Heading as="h3" size="small">
            2. What was audited
          </Heading>
          <Field
            id="name"
            label="Audit name"
            value={form.name}
            placeholder="e.g. Vault v2 audit"
            onChange={set("name")}
          />
          <Field
            id="auditor"
            label="Auditor"
            value={form.auditor}
            placeholder="e.g. Acme Security, or Internal"
            onChange={set("auditor")}
          />
          <Stack space="space.050">
            <Label labelFor="host">Code host</Label>
            <Select
              inputId="host"
              options={HOSTS}
              value={HOSTS.find((h) => h.value === form.host)}
              onChange={(option: { value?: string } | null) =>
                setForm((f) => ({ ...f, host: (option?.value as CodeHost) ?? "bitbucket" }))
              }
            />
            <HelperMessage>
              {form.host === "bitbucket"
                ? "The merge check runs in the AuditGate for Bitbucket app."
                : `The check runs in ${form.host === "github" ? "GitHub Actions" : "GitLab CI"}. Setup: docs/GITHUB_GITLAB.md in the AuditGate repository.`}
            </HelperMessage>
          </Stack>
          <Inline space="space.200" shouldWrap>
            <Field
              id="workspace"
              label={WORKSPACE_LABEL[form.host]}
              value={form.workspace}
              placeholder="e.g. auditgate-demo"
              onChange={set("workspace")}
            />
            <Field
              id="repo"
              label="Repository"
              value={form.repoSlug}
              placeholder="e.g. vault-v2"
              onChange={set("repoSlug")}
            />
          </Inline>
          <Field
            id="commit"
            label="Audited commit"
            value={form.auditedCommit}
            placeholder="e.g. 3f1c2a9e0b7d… (all 40 characters)"
            helper="The exact commit the auditor reviewed. In the repo, run: git rev-parse HEAD"
            monospace
            onChange={set("auditedCommit")}
          />
          <Stack space="space.050">
            <Label labelFor="scope">Files in scope</Label>
            <TextArea
              id="scope"
              value={form.scope}
              minimumRows={4}
              isMonospaced
              placeholder="e.g. src/TokenVault.sol (one path per line)"
              onChange={(e) =>
                set("scope")(
                  String((e as unknown as { target?: { value?: string } }).target?.value ?? ""),
                )
              }
            />
            <HelperMessage>
              One path per line, relative to the repo root. A change to any of these files after the
              audited commit counts as drift.
            </HelperMessage>
          </Stack>
          <Inline space="space.100" alignBlock="center">
            <Toggle
              id="strict"
              isChecked={form.blockOnUnreviewedChanges}
              onChange={() =>
                setForm((f) => ({ ...f, blockOnUnreviewedChanges: !f.blockOnUnreviewedChanges }))
              }
            />
            <Label labelFor="strict">
              Block merges on any change to an audited file until someone re-reviews it
            </Label>
          </Inline>
        </Stack>
      </Box>

      {error ? <ErrorMessage>{error}</ErrorMessage> : null}
      <Inline space="space.100">
        <LoadingButton
          appearance="primary"
          isLoading={saving}
          isDisabled={!preview}
          onClick={submit}
        >
          {preview ? `Create audit and ${plural(preview.total, "issue")}` : "Create audit"}
        </LoadingButton>
        <Button appearance="subtle" onClick={cancel}>
          Cancel
        </Button>
      </Inline>
    </Stack>
  );
};

// ---------- Check a change (what the merge check would say, without Bitbucket) ----------

const CheckChange = ({ auditId, auditedCommit }: { auditId: string; auditedCommit: string }) => {
  const [text, setText] = useState("");
  const [result, setResult] = useState<CheckChangeResult>();
  const [error, setError] = useState<string>();
  const [checking, setChecking] = useState(false);

  const check = async () => {
    setChecking(true);
    setError(undefined);
    const r = await call<CheckChangeResult>(RESOLVERS.checkChange, { auditId, changedFiles: text });
    setChecking(false);
    if (r.ok) setResult(r.data);
    else {
      setResult(undefined);
      setError(r.error);
    }
  };

  const head = {
    cells: [
      { key: "file", content: "Audited file" },
      { key: "change", content: "Change" },
      { key: "findings", content: "Findings it affects" },
    ],
  };
  const rows = (result?.changedAuditedFiles || []).map((f) => ({
    key: f.path,
    cells: [
      { key: "file", content: <Code>{f.path}</Code> },
      {
        key: "change",
        content: <Text>{f.renamedTo ? `renamed to ${f.renamedTo}` : f.status}</Text>,
      },
      {
        key: "findings",
        content: f.findings.length ? (
          <Inline space="space.050" shouldWrap>
            {f.findings.map((id) => (
              <Code key={id}>{id}</Code>
            ))}
          </Inline>
        ) : (
          <Text color="color.text.subtlest">No findings in this file, but it was audited</Text>
        ),
      },
    ],
  }));

  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Heading as="h3" size="small">
          Check a change
        </Heading>
        <Text>
          See what the release gate would say about a branch or pull request. Paste the files that
          changed since the audited commit, and AuditGate shows which findings drifted and whether
          the merge would be blocked. Nothing is saved.
        </Text>
        <Stack space="space.050">
          <Label labelFor="changed-files">Changed files</Label>
          <TextArea
            id="changed-files"
            minimumRows={5}
            isMonospaced
            value={text}
            placeholder="e.g. M  src/TokenVault.sol (one file per line)"
            onChange={(e) =>
              setText(String((e as unknown as { target?: { value?: string } }).target?.value ?? ""))
            }
          />
          <HelperMessage>
            {`In the repo, run: git diff --name-status ${shortSha(auditedCommit)} HEAD   (one path per line also works)`}
          </HelperMessage>
        </Stack>
        <Inline>
          <LoadingButton
            appearance="primary"
            isLoading={checking}
            isDisabled={!text.trim()}
            onClick={check}
          >
            Check
          </LoadingButton>
          <Button
            appearance="subtle"
            onClick={() => setText("M\tsrc/RewardsDistributor.sol\nM\tREADME.md")}
          >
            Fill in an example
          </Button>
        </Inline>
        {error ? <ErrorMessage>{error}</ErrorMessage> : null}
        {result ? (
          <Stack space="space.150">
            <GateMessage gate={result.gate} />
            {rows.length ? (
              <DynamicTable head={head} rows={rows} label="Changed audited files" />
            ) : (
              <Text>{`None of the ${plural(result.filesRead, "changed file")} is in the audit scope.`}</Text>
            )}
            {result.outOfScopeFiles.length ? (
              <Text size="small" color="color.text.subtlest">
                {`Outside the audit scope, so not drift: ${result.outOfScopeFiles.slice(0, 8).join(", ")}${result.outOfScopeFiles.length > 8 ? ` and ${result.outOfScopeFiles.length - 8} more` : ""}`}
              </Text>
            ) : null}
            <Text
              size="small"
              color="color.text.subtlest"
            >{`Compared with the audited commit ${shortSha(result.comparedTo)}.`}</Text>
          </Stack>
        ) : null}
      </Stack>
    </Box>
  );
};

// ---------- Check a deployment (deployed code vs. the audited build) ----------

const VERDICT_TITLE: Record<DeploymentCheck["verdict"], string> = {
  match: "This is the audited build",
  "same-code-other-metadata": "Same code, different metadata",
  different: "This is not the audited build",
  "no-code": "No contract at this address",
  proxy: "This is a proxy",
};

const VERDICT_APPEARANCE: Record<
  DeploymentCheck["verdict"],
  "success" | "information" | "warning" | "error"
> = {
  match: "success",
  "same-code-other-metadata": "information",
  different: "error",
  "no-code": "warning",
  proxy: "warning",
};

const DeploymentCard = ({
  auditId,
  build,
  onChanged,
}: {
  auditId: string;
  build: BuildView;
  onChanged: () => void;
}) => {
  const [picked, setPicked] = useState<PickedFile[]>([]);
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const [contract, setContract] = useState<string>();
  const [code, setCode] = useState("");
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<DeploymentCheck>();
  const [checkError, setCheckError] = useState<string>();

  const found: PickedContract[] = picked.flatMap((p) => (p.ok ? p.contracts : []));
  const ready = found.filter((c) => chosen[c.key] ?? c.suggested);
  const tooMany = ready.length > 10;
  const selected = contract ?? build.contracts[0]?.name;

  const save = async () => {
    setSaving(true);
    setSaveError(undefined);
    const r = await call<AuditDetail>(RESOLVERS.addBuildContracts, {
      auditId,
      artifacts: ready.map((p) => p.artifact),
    });
    setSaving(false);
    if (!r.ok) return setSaveError(r.error);
    setPicked([]);
    setChosen({});
    onChanged();
  };

  const remove = async (name: string) => {
    setRemoving(name);
    setSaveError(undefined);
    const r = await call<AuditDetail>(RESOLVERS.removeBuildContract, { auditId, contract: name });
    setRemoving(undefined);
    if (!r.ok) return setSaveError(r.error);
    if (contract === name) setContract(undefined);
    onChanged();
  };

  const check = async () => {
    if (!selected) return;
    setChecking(true);
    setCheckError(undefined);
    const r = await call<DeploymentCheck>(RESOLVERS.checkDeployment, {
      auditId,
      contract: selected,
      code,
    });
    setChecking(false);
    if (r.ok) setResult(r.data);
    else {
      setResult(undefined);
      setCheckError(r.error);
    }
  };

  const head = {
    cells: [
      { key: "name", content: "Contract" },
      { key: "file", content: "Source" },
      { key: "size", content: "Runtime code" },
      { key: "immutables", content: "Set at deploy" },
      { key: "remove", content: "" },
    ],
  };
  const rows = build.contracts.map((c) => ({
    key: c.name,
    cells: [
      { key: "name", content: <Code>{c.name}</Code> },
      { key: "file", content: <Text>{c.file}</Text> },
      { key: "size", content: <Text>{`${c.bytes.toLocaleString("en-US")} bytes`}</Text> },
      {
        key: "immutables",
        content: <Text>{c.immutables ? plural(c.immutables, "immutable") : "Nothing"}</Text>,
      },
      {
        key: "remove",
        content: (
          <LoadingButton
            appearance="subtle"
            spacing="compact"
            isLoading={removing === c.name}
            isDisabled={Boolean(removing) || saving}
            onClick={() => remove(c.name)}
          >
            Remove
          </LoadingButton>
        ),
      },
    ],
  }));

  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Heading as="h3" size="small">
          Check a deployment
        </Heading>
        <Text>
          Compare the code deployed on chain with the audited build. Values set in the constructor
          (immutables) are not compared. Nothing is saved.
        </Text>

        {build.contracts.length ? (
          <Stack space="space.050">
            <DynamicTable head={head} rows={rows} label="Audited build" />
            {build.updatedAt ? (
              <Text size="small" color="color.text.subtlest">
                {`Audited build last changed ${formatDate(build.updatedAt)}${build.byName ? ` by ${build.byName}` : ""}.`}
              </Text>
            ) : null}
          </Stack>
        ) : (
          <Text color="color.text.subtlest">
            No audited build yet. A project admin adds it below, from Foundry&apos;s out/ folder or
            Hardhat&apos;s build-info file.
          </Text>
        )}

        <Stack space="space.100">
          <FilePicker
            label="Add the audited build (project admins)"
            description="Foundry: the per-contract files from out/, such as out/TokenVault.sol/TokenVault.json. Hardhat: the build-info file from artifacts/build-info/. Build them at the audited commit. Only the runtime code is sent."
            onChange={(files) => {
              setPicked((files || []).map((f) => readArtifactFile(f.name, f.data)));
              setChosen({});
            }}
          />
          {found.length ? (
            <Stack space="space.050">
              <Text size="small" color="color.text.subtlest">
                Tick the contracts you deploy, up to 10. Dependencies, tests and mocks start
                unticked.
              </Text>
              {found.map((c) => (
                <Checkbox
                  key={c.key}
                  name={c.key}
                  label={`${c.name} (${c.file})`}
                  isChecked={chosen[c.key] ?? c.suggested}
                  onChange={(e: { target: { checked?: boolean } }) =>
                    setChosen((m) => ({ ...m, [c.key]: e.target.checked === true }))
                  }
                />
              ))}
            </Stack>
          ) : null}
          {picked
            .filter((p) => !p.ok)
            .map((p) => (
              <ErrorMessage
                key={p.fileName}
              >{`${p.fileName}: ${p.ok ? "" : p.error}`}</ErrorMessage>
            ))}
          {tooMany ? <ErrorMessage>Tick at most 10 contracts.</ErrorMessage> : null}
          {saveError ? <ErrorMessage>{saveError}</ErrorMessage> : null}
          <Inline>
            <LoadingButton isLoading={saving} isDisabled={!ready.length || tooMany} onClick={save}>
              {ready.length
                ? `Add ${ready.map((p) => p.name).join(", ")}`
                : "Add to the audited build"}
            </LoadingButton>
          </Inline>
        </Stack>

        {build.contracts.length ? (
          <Stack space="space.100">
            <Stack space="space.050">
              <Label labelFor="deploy-contract">Contract</Label>
              <Select
                inputId="deploy-contract"
                options={build.contracts.map((c) => ({ label: c.name, value: c.name }))}
                value={selected ? { label: selected, value: selected } : undefined}
                onChange={(option: { value?: string } | null) => {
                  setContract(option?.value);
                  setResult(undefined);
                }}
              />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="deployed-code">Deployed code</Label>
              <TextArea
                id="deployed-code"
                minimumRows={4}
                isMonospaced
                value={code}
                placeholder="0x6080..."
                onChange={(e) =>
                  setCode(
                    String((e as unknown as { target?: { value?: string } }).target?.value ?? ""),
                  )
                }
              />
              <HelperMessage>
                Run: cast code ADDRESS --rpc-url YOUR_RPC_URL and paste the output. A JSON-RPC
                eth_getCode response also works.
              </HelperMessage>
            </Stack>
            <Inline>
              <LoadingButton
                appearance="primary"
                isLoading={checking}
                isDisabled={!code.trim() || !selected}
                onClick={check}
              >
                Check
              </LoadingButton>
            </Inline>
            {checkError ? <ErrorMessage>{checkError}</ErrorMessage> : null}
            {result ? (
              <SectionMessage
                appearance={VERDICT_APPEARANCE[result.verdict]}
                title={VERDICT_TITLE[result.verdict]}
              >
                <Stack space="space.050">
                  <Text>{result.message}</Text>
                </Stack>
              </SectionMessage>
            ) : null}
          </Stack>
        ) : null}
      </Stack>
    </Box>
  );
};

// ---------- One audit ----------

const AuditPage = ({ id, back }: { id: string; back: () => void }) => {
  const [detail, setDetail] = useState<AuditDetail>();
  const [error, setError] = useState<string>();
  const [report, setReport] = useState<ReportUpload>();
  const [reimporting, setReimporting] = useState(false);
  const [reimportError, setReimportError] = useState<string>();
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    call<AuditDetail>(RESOLVERS.getAudit, { auditId: id }).then((r) => {
      if (cancelled) return;
      if (!r.ok) return setError(r.error);
      setDetail(r.data);
      const state = r.data.summary.import.state;
      if (state === "queued" || state === "running") setTimeout(() => setTick((t) => t + 1), 2000);
    });
    return () => {
      cancelled = true;
    };
  }, [id, tick]);

  const reimport = async () => {
    if (!report) return;
    setReimporting(true);
    setReimportError(undefined);
    const r = await call<AuditSummary>(RESOLVERS.reimport, { auditId: id, report });
    setReimporting(false);
    if (!r.ok) return setReimportError(r.error);
    setReport(undefined);
    setTick((t) => t + 1);
  };

  if (error)
    return (
      <SectionMessage appearance="error" title="Couldn't load this audit">
        <Text>{error}</Text>
      </SectionMessage>
    );
  if (!detail) return <Spinner label="Loading audit" />;
  const { summary, findings, lastImport } = detail;
  const importing = summary.import.state === "queued" || summary.import.state === "running";

  const head = {
    cells: [
      { key: "id", content: "ID", isSortable: true },
      { key: "severity", content: "Severity" },
      { key: "title", content: "Finding" },
      { key: "file", content: "Location" },
      { key: "status", content: "Status" },
      { key: "jira", content: "Issue" },
    ],
  };
  const rows = findings.map((f) => ({
    key: f.id,
    cells: [
      { key: f.externalId, content: <Code>{f.externalId}</Code> },
      { key: "severity", content: <SeverityLozenge severity={f.severity} /> },
      { key: "title", content: <Text maxLines={2}>{f.title}</Text> },
      {
        key: "file",
        content: f.sourceUrl ? (
          <Link href={f.sourceUrl} openNewTab>
            {f.lines ? `${f.file}#L${f.lines[0]}` : f.file}
          </Link>
        ) : (
          <Text color="color.text.subtlest">No location</Text>
        ),
      },
      { key: "status", content: <StatusLozenge status={f.status} /> },
      {
        key: "jira",
        content: f.jiraKey ? (
          <Link href={`/browse/${f.jiraKey}`}>{f.jiraKey}</Link>
        ) : (
          <Text color="color.text.subtlest">Pending</Text>
        ),
      },
    ],
  }));

  return (
    <Stack space="space.300">
      <Inline spread="space-between" alignBlock="start">
        <Stack space="space.050">
          <Heading as="h2" size="medium">
            {summary.name}
          </Heading>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Text>{summary.auditor}</Text>
            <Text color="color.text.subtlest">·</Text>
            <Text>{summary.repo}</Text>
            <Text color="color.text.subtlest">· audited at</Text>
            <Code>{shortSha(summary.auditedCommit)}</Code>
          </Inline>
        </Stack>
        <Button appearance="subtle" onClick={back}>
          Back to audits
        </Button>
      </Inline>

      <ImportMessage status={summary.import} />
      {!importing ? <GateMessage gate={summary.gate} /> : null}
      {!importing && !summary.gate.pass ? <BlockerOwnersCard auditId={id} /> : null}

      <Inline space="space.300" shouldWrap>
        <Stack space="space.050">
          <Text weight="semibold">By severity</Text>
          <SeverityCounts counts={summary.bySeverity} />
        </Stack>
        <Stack space="space.050">
          <Text weight="semibold">Last import</Text>
          <Text>
            {[
              lastImport.added.length ? `${lastImport.added.length} new` : "",
              lastImport.changed.length ? `${lastImport.changed.length} changed` : "",
              lastImport.unchanged.length ? `${lastImport.unchanged.length} unchanged` : "",
              lastImport.missing.length
                ? `${lastImport.missing.length} no longer in the report (${lastImport.missing.join(", ")})`
                : "",
            ]
              .filter(Boolean)
              .join(", ") || "Nothing imported yet."}
          </Text>
        </Stack>
      </Inline>

      <DynamicTable head={head} rows={rows} label="Findings" rowsPerPage={25} />

      {!importing ? (
        <CheckChange auditId={summary.id} auditedCommit={summary.auditedCommit} />
      ) : null}

      {!importing ? (
        <DeploymentCard
          auditId={summary.id}
          build={detail.build}
          onChanged={() => setTick((t) => t + 1)}
        />
      ) : null}

      {!importing ? (
        <ReviewSignOff
          auditId={summary.id}
          reviews={detail.reviews}
          onSigned={() => setTick((t) => t + 1)}
        />
      ) : null}

      <Box xcss={card}>
        <Stack space="space.150">
          <Heading as="h3" size="small">
            Re-import the report
          </Heading>
          <Text>
            Upload a newer version of the same report. Existing issues are updated, new findings get
            new issues, and statuses are kept. Nothing is duplicated.
          </Text>
          <ReportInput onReport={setReport} />
          {reimportError ? <ErrorMessage>{reimportError}</ErrorMessage> : null}
          <Inline>
            <LoadingButton
              isLoading={reimporting}
              isDisabled={!report || importing}
              onClick={reimport}
            >
              Re-import
            </LoadingButton>
          </Inline>
        </Stack>
      </Box>
    </Stack>
  );
};

// ---------- Re-review sign-off ----------

const ReviewSignOff = ({
  auditId,
  reviews,
  onSigned,
}: {
  auditId: string;
  reviews: AuditDetail["reviews"];
  onSigned: () => void;
}) => {
  const [commit, setCommit] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  const sign = async () => {
    setSaving(true);
    setError(undefined);
    setDone(undefined);
    const r = await call<AuditDetail>(RESOLVERS.signOffReview, { auditId, commit, note });
    setSaving(false);
    if (!r.ok) return setError(r.error);
    const latest = r.data.reviews[0];
    setDone(
      latest && latest.verified.length
        ? `Signed off. Verified: ${latest.verified.join(", ")}.`
        : "Signed off. No findings were waiting for a re-check.",
    );
    setCommit("");
    setNote("");
    onSigned();
  };

  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Heading as="h3" size="small">
          Re-review sign-off
        </Heading>
        <Text>
          Confirm that you reviewed every change since the audit, up to one commit, normally the
          head of the pull request. Findings marked fixed become Verified, and the Bitbucket merge
          check passes for exactly that commit if no Critical or High finding is still open. The
          next commit that touches audited code needs a new sign-off. Project admins only.
        </Text>
        <Stack space="space.050">
          <Label labelFor="signoff-commit">Reviewed commit</Label>
          <Textfield
            id="signoff-commit"
            value={commit}
            placeholder="e.g. 4ee607f… (all 40 characters)"
            onChange={(e) => setCommit(String(e.target.value ?? ""))}
          />
          <HelperMessage>
            In the repo, on the reviewed branch, run: git rev-parse HEAD
          </HelperMessage>
        </Stack>
        <Stack space="space.050">
          <Label labelFor="signoff-note">What you reviewed</Label>
          <Textfield
            id="signoff-note"
            value={note}
            placeholder="e.g. PR #1, fixes for C-01 and H-01 to H-03"
            onChange={(e) => setNote(String(e.target.value ?? ""))}
          />
        </Stack>
        {error && <ErrorMessage>{error}</ErrorMessage>}
        {done && (
          <SectionMessage appearance="success" title="Re-review recorded">
            <Text>{done}</Text>
          </SectionMessage>
        )}
        <Inline>
          <LoadingButton appearance="primary" isLoading={saving} onClick={sign}>
            Sign off this commit
          </LoadingButton>
        </Inline>
        {reviews.length > 0 && (
          <Stack space="space.075">
            <Text weight="bold">Sign-offs</Text>
            {reviews.slice(0, 5).map((r) => (
              <Text key={`${r.commit}-${r.at}`} size="small">
                {`${shortSha(r.commit)} · ${r.byName} · ${formatDate(r.at)} · ${r.note}${r.verified.length ? ` · verified ${r.verified.join(", ")}` : ""}`}
              </Text>
            ))}
          </Stack>
        )}
      </Stack>
    </Box>
  );
};

// ---------- Connect Bitbucket ----------

const SetupValue = ({ label, value }: { label: string; value: string }) => (
  <Stack space="space.050">
    <Text weight="bold">{label}</Text>
    <Code>{value}</Code>
  </Stack>
);

const ConnectBitbucket = ({ back }: { back: () => void }) => {
  const [setup, setSetup] = useState<BitbucketSetup>();
  const [error, setError] = useState<string>();
  const [showSecret, setShowSecret] = useState(false);
  const [signing, setSigning] = useState<string>();
  const [signed, setSigned] = useState<Record<string, string>>({});

  useEffect(() => {
    call<BitbucketSetup>(RESOLVERS.bitbucketSetup).then((r) =>
      r.ok ? setSetup(r.data) : setError(r.error),
    );
  }, []);

  const sign = async (auditId: string) => {
    setSigning(auditId);
    const r = await call<AuditSummary>(RESOLVERS.signIssues, { auditId });
    setSigning(undefined);
    setSigned((prev) => ({
      ...prev,
      [auditId]: r.ok ? "Signing started. It takes a few seconds per issue." : r.error,
    }));
  };

  return (
    <Stack space="space.200">
      <Inline>
        <Button appearance="subtle" onClick={back}>
          Back to audits
        </Button>
      </Inline>
      <Heading as="h2" size="medium">
        Connect Bitbucket
      </Heading>
      <Text>
        The AuditGate merge check runs in Bitbucket and reads this project&apos;s findings from
        Jira. It blocks a pull request while a Critical or High finding is open, or while it changes
        audited code that nobody has re-reviewed.
      </Text>
      {error && (
        <SectionMessage appearance="warning" title="Can't show the setup">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {!setup && !error && <Spinner label="Loading setup" />}
      {setup && (
        <Stack space="space.300">
          <Box xcss={card}>
            <Stack space="space.150">
              <Heading as="h3" size="small">
                1. Paste these into Bitbucket
              </Heading>
              <Text>
                In each repository below, open Repository settings, then AuditGate under Forge Apps.
              </Text>
              <SetupValue label="Jira site ID" value={setup.cloudId} />
              <Stack space="space.050">
                <Text weight="bold">Signing secret</Text>
                {showSecret ? (
                  <Code>{setup.signingSecret}</Code>
                ) : (
                  <Inline>
                    <Button onClick={() => setShowSecret(true)}>Show signing secret</Button>
                  </Inline>
                )}
                <HelperMessage>
                  Treat it like a password. With it, someone could make edited finding data look
                  genuine to the merge check.
                </HelperMessage>
              </Stack>
              <Text>
                Bitbucket also asks for your Atlassian account email and an API token. Create the
                token at id.atlassian.com, under Security, with the scope read:jira-work only. The
                merge check never changes anything in Jira.
              </Text>
              <Link href="https://id.atlassian.com/manage-profile/security/api-tokens" openNewTab>
                Create an API token
              </Link>
              <Text>
                GitHub Actions and GitLab CI use the same values: the site ID, the signing secret,
                the email and the token. Set the audit&apos;s workspace and repository to the GitHub
                owner and repository, or the GitLab group and project.
              </Text>
              <Link
                href="https://github.com/softalpha0/auditgate/blob/main/docs/GITHUB_GITLAB.md"
                openNewTab
              >
                Set up GitHub or GitLab
              </Link>
            </Stack>
          </Box>
          <Box xcss={card}>
            <Stack space="space.150">
              <Heading as="h3" size="small">
                2. Sign the existing issues
              </Heading>
              <Text>
                Issues created before this version don&apos;t carry signed data yet, and the merge
                check ignores data it can&apos;t verify. Do this once per audit. New imports and
                status changes are signed automatically.
              </Text>
              {setup.repos.length === 0 && <Text>No audits in this project yet.</Text>}
              {setup.repos.map(({ repo, audits }) => (
                <Stack key={repo} space="space.100">
                  <Text weight="bold">{repo}</Text>
                  {audits.map((a) => (
                    <Stack key={a.id} space="space.050">
                      <Inline space="space.100" alignBlock="center">
                        <Text>{a.name}</Text>
                        <LoadingButton isLoading={signing === a.id} onClick={() => sign(a.id)}>
                          Sign issues
                        </LoadingButton>
                      </Inline>
                      {signed[a.id] && (
                        <Text size="small" color="color.text.subtle">
                          {signed[a.id]}
                        </Text>
                      )}
                    </Stack>
                  ))}
                </Stack>
              ))}
            </Stack>
          </Box>
        </Stack>
      )}
    </Stack>
  );
};

const App = () => {
  const [view, setView] = useState<View>({ name: "list" });
  const toList = useCallback(() => setView({ name: "list" }), []);
  const open = useCallback((id: string) => setView({ name: "audit", id }), []);

  if (view.name === "new") return <NewAudit done={open} cancel={toList} />;
  if (view.name === "audit") return <AuditPage id={view.id} back={toList} />;
  if (view.name === "bitbucket") return <ConnectBitbucket back={toList} />;
  return (
    <AuditList
      open={open}
      create={() => setView({ name: "new" })}
      connect={() => setView({ name: "bitbucket" })}
    />
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
