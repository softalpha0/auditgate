import React, { useEffect, useState } from "react";
import ForgeReconciler, {
  Box,
  Button,
  Checkbox,
  Code,
  ErrorMessage,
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
  Textfield,
  xcss,
} from "@forge/react";
import type {
  AuditedBuild,
  DeploymentCheck,
  SaveSettingsInput,
  SaveSettingsResult,
  SettingsStatus,
  WatchedAddress,
} from "../shared/contract";
import { MAX_WATCHES, NETWORKS, RESOLVERS } from "../shared/contract";
import { call } from "./api";

const card = xcss({
  padding: "space.200",
  borderColor: "color.border",
  borderWidth: "border.width",
  borderStyle: "solid",
  borderRadius: "radius.medium",
});

const empty: SaveSettingsInput = {
  cloudId: "",
  email: "",
  token: "",
  signingSecret: "",
  writeBack: false,
};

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

type Option = { label: string; value: string };

const networkName = (id: string) => NETWORKS.find((n) => n.id === id)?.name ?? id;
const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

/** The addresses the daily check reads, with how each one stood at the last check. */
const WatchList = ({
  watches,
  onChange,
}: {
  watches: WatchedAddress[];
  onChange: (w: WatchedAddress[]) => void;
}) => {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string>();

  const runNow = async () => {
    setRunning(true);
    setError(undefined);
    const r = await call<WatchedAddress[]>(RESOLVERS.runWatches);
    setRunning(false);
    if (r.ok) onChange(r.data);
    else setError(r.error);
  };
  const remove = async (id: string) => {
    setError(undefined);
    const r = await call<WatchedAddress[]>(RESOLVERS.removeWatch, { id });
    if (r.ok) onChange(r.data);
    else setError(r.error);
  };

  return (
    <Stack space="space.100">
      <Heading as="h4" size="xsmall">
        Checked every day
      </Heading>
      <Text>
        Once a day, AuditGate reads the code at each address below. When it isn't the audited build,
        AuditGate opens a Jira issue in the project with the audit's findings, and no other one
        until the code matches again. The API token saved above needs the write:jira-work scope.
      </Text>
      {watches.map((w) => {
        const verdict = w.last?.verdict;
        return (
          <SectionMessage
            key={w.id}
            appearance={!verdict || verdict === "error" ? "warning" : VERDICT_APPEARANCE[verdict]}
            title={`${w.contract} on ${networkName(w.network)}`}
          >
            <Code>{w.address}</Code>
            {w.last ? (
              <Text>
                {`${when(w.last.at)}: ${verdict === "error" ? "couldn't check. " : ""}${w.last.message}`}
              </Text>
            ) : null}
            {w.issueKey ? <Text>{`Open Jira issue: ${w.issueKey}.`}</Text> : null}
            {w.last?.jiraError ? <Text>{w.last.jiraError}</Text> : null}
            <Inline>
              <Button appearance="subtle" onClick={() => void remove(w.id)}>
                Stop checking
              </Button>
            </Inline>
          </SectionMessage>
        );
      })}
      <Inline>
        <LoadingButton isLoading={running} onClick={runNow}>
          Check these addresses now
        </LoadingButton>
      </Inline>
      {error ? <ErrorMessage>{error}</ErrorMessage> : null}
    </Stack>
  );
};

/** Compares a deployed contract with the audited build signed in Jira. */
const DeployedContracts = () => {
  const [builds, setBuilds] = useState<AuditedBuild[]>();
  const [loadError, setLoadError] = useState<string>();
  const [target, setTarget] = useState<string>();
  const [network, setNetwork] = useState<string>(NETWORKS[0].id);
  const [address, setAddress] = useState("");
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<DeploymentCheck>();
  const [error, setError] = useState<string>();
  const [watches, setWatches] = useState<WatchedAddress[]>([]);
  const [watching, setWatching] = useState(false);
  const [watchError, setWatchError] = useState<string>();

  useEffect(() => {
    void call<AuditedBuild[]>(RESOLVERS.listBuilds).then((r) =>
      r.ok ? setBuilds(r.data) : setLoadError(r.error),
    );
    void call<WatchedAddress[]>(RESOLVERS.listWatches).then((r) => {
      if (r.ok) setWatches(r.data);
    });
  }, []);

  const targets: Option[] = (builds ?? []).flatMap((b) =>
    b.contracts.map((c) => ({
      label: `${c.name} (${b.auditName})`,
      value: JSON.stringify([b.auditId, c.name]),
    })),
  );
  const selected = targets.find((t) => t.value === target) ?? targets[0];
  const networks: Option[] = NETWORKS.map((n) => ({ label: n.name, value: n.id }));

  const watch = async () => {
    setWatching(true);
    setWatchError(undefined);
    const r = await call<WatchedAddress[]>(RESOLVERS.addWatch, checkInput());
    setWatching(false);
    if (r.ok) setWatches(r.data);
    else setWatchError(r.error);
  };

  const checkInput = () => {
    const [auditId, contract] = JSON.parse(selected?.value ?? "[]") as [string, string];
    return { auditId, contract, network, address };
  };

  const check = async () => {
    if (!selected) return;
    setChecking(true);
    setError(undefined);
    setWatchError(undefined);
    const r = await call<DeploymentCheck>(RESOLVERS.checkAddress, checkInput());
    setChecking(false);
    if (r.ok) setResult(r.data);
    else {
      setResult(undefined);
      setError(r.error);
    }
  };

  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Heading as="h3" size="small">
          Check a deployed contract
        </Heading>
        <Text>
          Compares the code at an address with the audited build signed in Jira. AuditGate reads the
          code from a public RPC node with one eth_getCode call. Values set in the constructor
          (immutables) are not compared. A check saves nothing unless you add the address to the
          daily check.
        </Text>
        {loadError ? <ErrorMessage>{loadError}</ErrorMessage> : null}
        {!builds && !loadError ? <Spinner label="Loading the audited build" /> : null}
        {builds && !targets.length ? (
          <Text color="color.text.subtlest">
            No audited build yet. In Jira, open the audit and add the build (Foundry artifacts or
            Hardhat's build-info file) under Check a deployment. Then reload this page.
          </Text>
        ) : null}
        {targets.length ? (
          <Stack space="space.100">
            <Stack space="space.050">
              <Label labelFor="deployed-contract">Contract</Label>
              <Select
                inputId="deployed-contract"
                options={targets}
                value={selected}
                onChange={(o: Option | null) => {
                  setTarget(o?.value);
                  setResult(undefined);
                }}
              />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="deployed-network">Network</Label>
              <Select
                inputId="deployed-network"
                options={networks}
                value={networks.find((n) => n.value === network)}
                onChange={(o: Option | null) => {
                  setNetwork(o?.value ?? NETWORKS[0].id);
                  setResult(undefined);
                }}
              />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="deployed-address">Address</Label>
              <Textfield
                id="deployed-address"
                isMonospaced
                placeholder="0x..."
                value={address}
                onChange={(e: { target: { value?: unknown } }) =>
                  setAddress(String(e.target.value ?? ""))
                }
              />
            </Stack>
            <Inline>
              <LoadingButton
                appearance="primary"
                isLoading={checking}
                isDisabled={!address.trim()}
                onClick={check}
              >
                Check now
              </LoadingButton>
            </Inline>
            {error ? <ErrorMessage>{error}</ErrorMessage> : null}
            {result ? (
              <SectionMessage
                appearance={VERDICT_APPEARANCE[result.verdict]}
                title={VERDICT_TITLE[result.verdict]}
              >
                <Text>{result.message}</Text>
              </SectionMessage>
            ) : null}
            {result && result.verdict !== "proxy" ? (
              <Inline>
                <LoadingButton
                  isLoading={watching}
                  isDisabled={watches.length >= MAX_WATCHES}
                  onClick={watch}
                >
                  Check this address every day
                </LoadingButton>
              </Inline>
            ) : null}
            {watchError ? <ErrorMessage>{watchError}</ErrorMessage> : null}
          </Stack>
        ) : null}
        {watches.length ? <WatchList watches={watches} onChange={setWatches} /> : null}
      </Stack>
    </Box>
  );
};

const Settings = () => {
  const [status, setStatus] = useState<SettingsStatus>();
  const [loadError, setLoadError] = useState<string>();
  const [form, setForm] = useState<SaveSettingsInput>(empty);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<SaveSettingsResult>();

  const load = () =>
    call<SettingsStatus>(RESOLVERS.getSettings).then((r) => {
      if (!r.ok) return setLoadError(r.error);
      setStatus(r.data);
      setForm({
        ...empty,
        cloudId: r.data.cloudId ?? "",
        email: r.data.email ?? "",
        writeBack: r.data.writeBack ?? false,
      });
    });
  useEffect(() => {
    void load();
  }, []);

  const set =
    (key: "cloudId" | "email" | "token" | "signingSecret") =>
    (e: { target: { value?: unknown } }) =>
      setForm((f) => ({ ...f, [key]: String(e.target.value ?? "") }));

  const save = async () => {
    setSaving(true);
    setError(undefined);
    setSaved(undefined);
    const r = await call<SaveSettingsResult>(RESOLVERS.saveSettings, form);
    setSaving(false);
    if (!r.ok) return setError(r.error);
    setSaved(r.data);
    void load();
  };

  const disconnect = async () => {
    const r = await call<null>(RESOLVERS.disconnect);
    if (!r.ok) return setError(r.error);
    setSaved(undefined);
    void load();
  };

  if (loadError)
    return (
      <SectionMessage appearance="error" title="Couldn't load AuditGate settings">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  if (!status) return <Spinner label="Loading settings" />;

  const keep = status.connected ? "Leave empty to keep the one already saved." : undefined;

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading as="h2" size="medium">
          AuditGate merge check
        </Heading>
        <Text>
          Blocks pull requests into {status.repo} while a Critical or High audit finding is open in
          Jira, or while they change audited code that nobody has re-reviewed. Findings are read
          from Jira with the account below. Nothing in Jira is changed unless you turn on recording
          drift.
        </Text>
      </Stack>

      {status.connected ? (
        <SectionMessage appearance="success" title="Connected to Jira">
          <Text>
            Reading findings as {status.email} from site <Code>{status.cloudId ?? ""}</Code>.
          </Text>
          <Text>
            {status.writeBack
              ? "Recording drift on Jira issues: on."
              : "Recording drift on Jira issues: off."}
          </Text>
        </SectionMessage>
      ) : (
        <SectionMessage appearance="warning" title="Not connected yet">
          <Text>
            Until this is set up, the merge check fails on every pull request, so nothing merges
            unchecked.
          </Text>
        </SectionMessage>
      )}

      {status.writeBack && status.lastWriteBack && (
        <SectionMessage
          appearance={status.lastWriteBack.failed.length ? "warning" : "information"}
          title="Last drift recorded in Jira"
        >
          <Text>
            {`Pull request #${status.lastWriteBack.prId} at ${status.lastWriteBack.commit.slice(0, 7)}, ${status.lastWriteBack.at.slice(0, 16).replace("T", " ")} UTC.`}
          </Text>
          {status.lastWriteBack.written.length > 0 && (
            <Text>{`Saved on ${status.lastWriteBack.written.join(", ")}.`}</Text>
          )}
          {status.lastWriteBack.failed.length > 0 && (
            <Text>
              {`Not saved on ${status.lastWriteBack.failed.join(", ")}: ${status.lastWriteBack.error ?? "Jira refused."} The merge check result isn't affected.`}
            </Text>
          )}
        </SectionMessage>
      )}

      <Box xcss={card}>
        <Stack space="space.200">
          <Text>
            In Jira, open the project with the audit, then AuditGate, then Connect Bitbucket. It
            shows the site ID and the signing secret.
          </Text>
          <Stack space="space.050">
            <Label labelFor="cloudId">Jira site ID</Label>
            <Textfield id="cloudId" value={form.cloudId} onChange={set("cloudId")} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="secret">Signing secret</Label>
            {/* Plain text on purpose: browsers put saved passwords into password fields, and a
                filled-in password here fails the check. The secret is shown in Jira anyway. */}
            <Textfield
              id="secret"
              name="auditgate-signing-secret"
              isMonospaced
              placeholder={status.connected ? "Saved. Paste a new one to replace it." : ""}
              value={form.signingSecret}
              onChange={set("signingSecret")}
            />
            {keep && <HelperMessage>{keep}</HelperMessage>}
          </Stack>
          <Stack space="space.050">
            <Label labelFor="email">Atlassian account email</Label>
            <Textfield id="email" value={form.email} onChange={set("email")} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="token">API token</Label>
            <Textfield
              id="token"
              name="auditgate-jira-api-token"
              type="password"
              value={form.token}
              onChange={set("token")}
            />
            <HelperMessage>
              {`Create a token with the scope read:jira-work${form.writeBack ? " and write:jira-work" : " only"}. ${keep ?? ""} If your browser fills this box in by itself, clear it: it needs the API token, not your password.`
                .replace(/\s+/g, " ")
                .trim()}
            </HelperMessage>
            <Link href="https://id.atlassian.com/manage-profile/security/api-tokens" openNewTab>
              Create an API token
            </Link>
          </Stack>
          <Stack space="space.050">
            <Checkbox
              name="writeBack"
              label="Record drift on Jira issues"
              isChecked={form.writeBack === true}
              onChange={(e: { target: { checked?: boolean } }) =>
                setForm((f) => ({ ...f, writeBack: e.target.checked === true }))
              }
            />
            <HelperMessage>
              When a pull request changes audited code, AuditGate marks the affected findings in
              Jira with the pull request and commit. The token then also needs write:jira-work.
              Leave it off to keep the token read-only; the merge check works the same either way.
            </HelperMessage>
          </Stack>
          {error && <ErrorMessage>{error}</ErrorMessage>}
          {saved && (
            <SectionMessage appearance="success" title="Saved">
              <Text>
                {saved.findings === 0
                  ? `Jira answered, but no audit covers ${status.repo} yet. The check will pass until one does.`
                  : `Found ${saved.findings} signed findings from ${saved.audits.join(", ")}. Next, add the check under Repository settings > Workflow > Custom merge checks.`}
              </Text>
            </SectionMessage>
          )}
          <Inline space="space.100">
            <LoadingButton appearance="primary" isLoading={saving} onClick={save}>
              Check and save
            </LoadingButton>
            {status.connected && (
              <Button appearance="subtle" onClick={disconnect}>
                Disconnect
              </Button>
            )}
          </Inline>
        </Stack>
      </Box>

      {status.connected && <DeployedContracts />}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Settings />
  </React.StrictMode>,
);
