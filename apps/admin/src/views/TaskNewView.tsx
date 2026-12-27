import { useContext, useEffect, useState } from 'react';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { Field, FieldDescription, FieldLabel } from '../../../../packages/registry/items/field/react/field.js';
import { Input } from '../../../../packages/registry/items/input/react/input.js';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
} from '../../../../packages/registry/items/select/react/select.js';
import { SegmentedControl, SegmentedControlItem } from '../../../../packages/registry/items/segmented-control/react/segmented-control.js';
import { Alert } from '../components/alert.js';
import { NavContext } from '../components/screen.js';
import { CreateDialog, DialogActions } from '../components/dialog.js';

const RUNNERS = ['http', 'docker', 'process', 'ssh', 'mcp', 'internal'] as const;
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

const RUNNER_HINTS: Record<string, string> = {
  http: 'Your code lives behind the URL: sched sends a request per run.',
  docker: 'Your code is the image; sched runs one container per run.',
  process: 'Your code is the command on the daemon host; sched spawns it per run (no shell).',
  ssh: 'Your code is the remote command; sched runs it over SSH.',
  mcp: 'The task calls one tool on an MCP server.',
  internal: 'The task runs an in-process handler registered by the embedding host.',
};

function argv(value: string): string[] {
  return value.trim().split(/\s+/).filter(Boolean);
}

export interface TaskNewViewProps {
  note: string;
  busy: boolean;
  onCreate: (definition: Record<string, unknown>) => void;
}

/** /tasks/new — register a runtime task (POST /tasks): runner-specific fields, no raw JSON. */
export function TaskNewView(props: TaskNewViewProps) {
  const { note, busy } = props;
  const nav = useContext(NavContext);
  const [name, setName] = useState('');
  const [label, setLabel] = useState('');
  const [description, setDescription] = useState('');
  const [paramsJson, setParamsJson] = useState('');
  const [runner, setRunner] = useState<string>('http');
  const [tz, setTz] = useState('');
  const [url, setUrl] = useState('');
  const [method, setMethod] = useState<string>('GET');
  const [image, setImage] = useState('');
  const [command, setCommand] = useState('');
  const [cwd, setCwd] = useState('');
  const [host, setHost] = useState('');
  const [username, setUsername] = useState('');
  const [keyFromEnv, setKeyFromEnv] = useState('');
  const [transport, setTransport] = useState<string>('stdio');
  const [tool, setTool] = useState('');
  const [handler, setHandler] = useState('');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!pending || busy) return;
    setPending(false);
    if (note === '' && !formError) nav.go('tasks');
  }, [pending, busy, note, formError, nav]);

  function buildConfig(): Record<string, unknown> | string {
    switch (runner) {
      case 'http':
        if (url.trim().length === 0) return 'url is required for the http runner';
        return { url: url.trim(), method };
      case 'docker':
        if (image.trim().length === 0) return 'image is required for the docker runner';
        return { image: image.trim() };
      case 'process': {
        const cmd = argv(command);
        if (cmd.length === 0) return 'command is required for the process runner';
        return { command: cmd, ...(cwd.trim() ? { cwd: cwd.trim() } : {}) };
      }
      case 'ssh':
        if (host.trim().length === 0) return 'host is required for the ssh runner';
        if (username.trim().length === 0) return 'username is required for the ssh runner';
        if (command.trim().length === 0) return 'command is required for the ssh runner';
        if (keyFromEnv.trim().length === 0) return 'keyFromEnv (secret env name) is required for the ssh runner';
        return {
          host: host.trim(),
          username: username.trim(),
          command: command.trim(),
          auth: { keyFromEnv: keyFromEnv.trim() },
        };
      case 'mcp':
        if (tool.trim().length === 0) return 'tool is required for the mcp runner';
        if (transport === 'stdio') {
          if (argv(command).length === 0) return 'command is required for a stdio MCP server';
          return { server: { transport: 'stdio', command: argv(command) }, tool: tool.trim() };
        }
        if (url.trim().length === 0) return 'url is required for an http MCP server';
        return { server: { transport: 'http', url: url.trim() }, tool: tool.trim() };
      case 'internal':
        if (handler.trim().length === 0) return 'handler is required for the internal runner';
        return { handler: handler.trim() };
      default:
        return {};
    }
  }

  function submit() {
    const taskName = name.trim();
    if (taskName.length === 0) {
      setFormError('name must be a non-empty string');
      return;
    }
    const config = buildConfig();
    if (typeof config === 'string') {
      setFormError(config);
      return;
    }
    let inputSchema: unknown;
    if (paramsJson.trim().length > 0) {
      try {
        const parsed = JSON.parse(paramsJson);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setFormError('params schema must be a JSON object');
          return;
        }
        inputSchema = parsed;
      } catch {
        setFormError('params schema must be valid JSON');
        return;
      }
    }
    setFormError('');
    const def: Record<string, unknown> = { name: taskName, runner, config };
    if (tz.trim().length > 0) def.tz = tz.trim();
    if (label.trim().length > 0) def.label = label.trim();
    if (description.trim().length > 0) def.description = description.trim();
    if (inputSchema !== undefined) def.inputSchema = inputSchema;
    setPending(true);
    props.onCreate(def);
  }

  return (
    <CreateDialog
      id="tasks-new"
      title="Create task"
      description="Register a runtime task. sched never hosts code — it calls the runner you pick."
      note={note ? <Alert data-testid="tasks-note">{note}</Alert> : null}
      onClose={() => nav.go('tasks')}
    >
      <form
        id="tasks-create"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) submit();
        }}
      >
        <Field name="task-name">
          <FieldLabel htmlFor="task-name">Name</FieldLabel>
          <Input
            id="task-name"
            autoComplete="off"
            placeholder="hello-world"
            value={name}
            onValueChange={(value: string) => setName(value)}
          />
        </Field>
        <Field name="task-label">
          <FieldLabel htmlFor="task-label">Label (optional)</FieldLabel>
          <Input
            id="task-label"
            autoComplete="off"
            placeholder="Nightly invoice sync"
            value={label}
            onValueChange={(value: string) => setLabel(value)}
          />
          <FieldDescription>Short human name shown in the admin UI.</FieldDescription>
        </Field>
        <Field name="task-description">
          <FieldLabel htmlFor="task-description">Description (optional)</FieldLabel>
          <textarea
            id="task-description"
            className="h-20 w-full rounded-[10px] border border-input bg-background px-3 py-2 text-[13px] text-foreground"
            placeholder="What this task does"
            value={description}
            onInput={(e: { currentTarget: { value: string } }) => setDescription(e.currentTarget.value)}
          />
        </Field>
        <Field name="task-runner">
          <FieldLabel>Runner</FieldLabel>
          <Select value={runner} onValueChange={(next: unknown) => typeof next === 'string' && setRunner(next)}>
            <SelectTrigger aria-label="Runner">
              <SelectValue placeholder="http" />
            </SelectTrigger>
            <SelectContent>
              {RUNNERS.map((r) => (
                <SelectItem key={r} value={r}>
                  <SelectItemText>{r}</SelectItemText>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>{RUNNER_HINTS[runner] ?? ''}</FieldDescription>
        </Field>
        <Field name="task-tz">
          <FieldLabel htmlFor="task-tz">Timezone (optional)</FieldLabel>
          <Input id="task-tz" autoComplete="off" placeholder="UTC" value={tz} onValueChange={(value: string) => setTz(value)} />
        </Field>

        {runner === 'http' ? (
          <>
            <Field name="task-url">
              <FieldLabel htmlFor="task-url">URL</FieldLabel>
              <Input
                id="task-url"
                autoComplete="off"
                placeholder="https://my.service/run"
                value={url}
                onValueChange={(value: string) => setUrl(value)}
              />
            </Field>
            <Field name="task-method">
              <FieldLabel>Method</FieldLabel>
              <Select value={method} onValueChange={(next: unknown) => typeof next === 'string' && setMethod(next)}>
                <SelectTrigger aria-label="HTTP method">
                  <SelectValue placeholder="GET" />
                </SelectTrigger>
                <SelectContent>
                  {HTTP_METHODS.map((m) => (
                    <SelectItem key={m} value={m}>
                      <SelectItemText>{m}</SelectItemText>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </>
        ) : null}

        {runner === 'docker' ? (
          <Field name="task-image">
            <FieldLabel htmlFor="task-image">Image</FieldLabel>
            <Input
              id="task-image"
              autoComplete="off"
              placeholder="alpine:3.20"
              value={image}
              onValueChange={(value: string) => setImage(value)}
            />
          </Field>
        ) : null}

        {runner === 'process' ? (
          <>
            <Field name="task-command">
              <FieldLabel htmlFor="task-command">Command (argv, space-separated)</FieldLabel>
              <Input
                id="task-command"
                autoComplete="off"
                placeholder="node C:/scripts/job.js"
                value={command}
                onValueChange={(value: string) => setCommand(value)}
              />
            </Field>
            <Field name="task-cwd">
              <FieldLabel htmlFor="task-cwd">Working directory (optional)</FieldLabel>
              <Input id="task-cwd" autoComplete="off" placeholder="daemon cwd" value={cwd} onValueChange={(value: string) => setCwd(value)} />
            </Field>
          </>
        ) : null}

        {runner === 'ssh' ? (
          <>
            <Field name="task-host">
              <FieldLabel htmlFor="task-host">Host</FieldLabel>
              <Input id="task-host" autoComplete="off" placeholder="box.example" value={host} onValueChange={(value: string) => setHost(value)} />
            </Field>
            <Field name="task-username">
              <FieldLabel htmlFor="task-username">Username</FieldLabel>
              <Input
                id="task-username"
                autoComplete="off"
                placeholder="deploy"
                value={username}
                onValueChange={(value: string) => setUsername(value)}
              />
            </Field>
            <Field name="task-key-env">
              <FieldLabel htmlFor="task-key-env">Key from env (secret name)</FieldLabel>
              <Input
                id="task-key-env"
                autoComplete="off"
                placeholder="SSH_KEY_BOX"
                value={keyFromEnv}
                onValueChange={(value: string) => setKeyFromEnv(value)}
              />
            </Field>
            <Field name="task-command">
              <FieldLabel htmlFor="task-command">Remote command</FieldLabel>
              <Input
                id="task-command"
                autoComplete="off"
                placeholder="/opt/jobs/run.sh"
                value={command}
                onValueChange={(value: string) => setCommand(value)}
              />
            </Field>
          </>
        ) : null}

        {runner === 'mcp' ? (
          <>
            <Field name="task-transport">
              <FieldLabel>Transport</FieldLabel>
              <SegmentedControl
                name="task-transport"
                value={transport}
                onValueChange={(next: string | null) => {
                  if (next === 'stdio' || next === 'http') setTransport(next);
                }}
              >
                <SegmentedControlItem value="stdio">stdio</SegmentedControlItem>
                <SegmentedControlItem value="http">http</SegmentedControlItem>
              </SegmentedControl>
            </Field>
            <Field name="task-tool">
              <FieldLabel htmlFor="task-tool">Tool</FieldLabel>
              <Input id="task-tool" autoComplete="off" placeholder="search" value={tool} onValueChange={(value: string) => setTool(value)} />
            </Field>
            {transport === 'stdio' ? (
              <Field name="task-command">
                <FieldLabel htmlFor="task-command">Server command (argv, space-separated)</FieldLabel>
                <Input
                  id="task-command"
                  autoComplete="off"
                  placeholder="npx -y @modelcontextprotocol/server-filesystem C:/data"
                  value={command}
                  onValueChange={(value: string) => setCommand(value)}
                />
              </Field>
            ) : (
              <Field name="task-url">
                <FieldLabel htmlFor="task-url">Server URL</FieldLabel>
                <Input
                  id="task-url"
                  autoComplete="off"
                  placeholder="https://mcp.example/mcp"
                  value={url}
                  onValueChange={(value: string) => setUrl(value)}
                />
              </Field>
            )}
          </>
        ) : null}

        {runner === 'internal' ? (
          <Field name="task-handler">
            <FieldLabel htmlFor="task-handler">Handler</FieldLabel>
            <Input
              id="task-handler"
              autoComplete="off"
              placeholder="my-handler"
              value={handler}
              onValueChange={(value: string) => setHandler(value)}
            />
          </Field>
        ) : null}

        <Field name="task-params">
          <FieldLabel htmlFor="task-params">Params schema (optional, JSON Schema)</FieldLabel>
          <textarea
            id="task-params"
            className="h-28 w-full rounded-[10px] border border-input bg-background px-3 py-2 font-mono text-sm text-foreground"
            placeholder={'{"type":"object","properties":{"region":{"type":"string","description":"Target region","default":"eu"}}}'}
            value={paramsJson}
            onInput={(e: { currentTarget: { value: string } }) => setParamsJson(e.currentTarget.value)}
          />
          <FieldDescription>
            Each property is a run parameter: its type, description and default are shown on the task page and
            validated on run.
          </FieldDescription>
        </Field>
        {formError ? <Alert data-testid="tasks-create-error">{formError}</Alert> : null}
        <DialogActions>
          <Button type="button" variant="default" size="md" onClick={() => nav.go('tasks')}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="md" disabled={busy}>
            Create task
          </Button>
        </DialogActions>
      </form>
    </CreateDialog>
  );
}
