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
import type { SourceCreateInput } from '../adapter.js';
import { Alert } from '../components/alert.js';
import { NavContext } from '../components/screen.js';
import { CreateDialog, DialogActions } from '../components/dialog.js';

const SOURCE_TYPES = ['http', 'docker', 'process', 'ssh', 'mcp', 'internal'] as const;

const TYPE_HINTS: Record<string, string> = {
  http: 'sched polls GET <manifest url> — the manifest (sched.manifest/v1) declares the tasks this source imports.',
  docker: 'sched reads /sched/manifest.json from the image (docker run --rm <image> cat).',
  process: 'sched reads the manifest from a local file or the stdout of a command.',
  ssh: 'sched runs cat <file> (or a command) on the remote host; the key comes from an env secret.',
  mcp: 'sched calls tools/list on the MCP server — one task per tool. Data is the server config (JSON).',
  internal: 'sched asks an in-process provider registered by the embedding host for the manifest.',
};

export interface SourceNewViewProps {
  note: string;
  busy: boolean;
  onCreate: (input: SourceCreateInput) => void;
}

/** /sources/new — declare a source (POST /sources): type-specific fields, manifest URL for http. */
export function SourceNewView(props: SourceNewViewProps) {
  const { note, busy } = props;
  const nav = useContext(NavContext);
  const [id, setId] = useState('');
  const [type, setType] = useState<string>('http');
  const [url, setUrl] = useState('');
  const [image, setImage] = useState('');
  const [file, setFile] = useState('');
  const [host, setHost] = useState('');
  const [keyFromEnv, setKeyFromEnv] = useState('');
  const [provider, setProvider] = useState('');
  const [serverJson, setServerJson] = useState('{\n  "transport": "stdio",\n  "command": ["npx", "-y", "@modelcontextprotocol/server-filesystem", "C:/data"]\n}');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!pending || busy) return;
    setPending(false);
    if (note === '' && !formError) nav.go('sources');
  }, [pending, busy, note, formError, nav]);

  function buildData(): Record<string, unknown> | string {
    switch (type) {
      case 'http':
        if (url.trim().length === 0) return 'manifest url is required for an http source';
        return { url: url.trim() };
      case 'docker':
        if (image.trim().length === 0) return 'image is required for a docker source';
        return { image: image.trim() };
      case 'process':
        if (file.trim().length === 0) return 'file path is required for a process source';
        return { file: file.trim() };
      case 'ssh':
        if (host.trim().length === 0) return 'host is required for an ssh source';
        if (file.trim().length === 0) return 'file path is required for an ssh source';
        if (keyFromEnv.trim().length === 0) return 'keyFromEnv (secret name) is required for an ssh source';
        return { host: host.trim(), file: file.trim(), auth: { keyFromEnv: keyFromEnv.trim() } };
      case 'internal':
        return provider.trim().length > 0 ? { provider: provider.trim() } : {};
      case 'mcp': {
        try {
          const parsed = JSON.parse(serverJson);
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return 'server config must be a JSON object';
          return { server: parsed };
        } catch {
          return 'server config must be valid JSON';
        }
      }
      default:
        return {};
    }
  }

  function submit() {
    const sourceId = id.trim();
    if (sourceId.length === 0) {
      setFormError('id must be a non-empty string');
      return;
    }
    const data = buildData();
    if (typeof data === 'string') {
      setFormError(data);
      return;
    }
    setFormError('');
    setPending(true);
    props.onCreate({ id: sourceId, type, data });
  }

  return (
    <CreateDialog
      id="sources-new"
      title="Create source"
      description="A source publishes a sched.manifest/v1 manifest; sched materialises its tasks."
      note={note}
      onClose={() => nav.go('sources')}
    >
      <form
        id="sources-create"
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) submit();
        }}
      >
        <Field name="source-id">
          <FieldLabel htmlFor="source-id">Id</FieldLabel>
          <Input id="source-id" autoComplete="off" placeholder="my-source" value={id} onValueChange={(value: string) => setId(value)} />
        </Field>
        <Field name="source-type">
          <FieldLabel>Type</FieldLabel>
          <Select value={type} onValueChange={(next: unknown) => typeof next === 'string' && setType(next)}>
            <SelectTrigger aria-label="Source type">
              <SelectValue placeholder="http" />
            </SelectTrigger>
            <SelectContent>
              {SOURCE_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  <SelectItemText>{t}</SelectItemText>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldDescription>{TYPE_HINTS[type] ?? ''}</FieldDescription>
        </Field>

        {type === 'http' ? (
          <Field name="source-url">
            <FieldLabel htmlFor="source-url">Manifest URL</FieldLabel>
            <Input
              id="source-url"
              autoComplete="off"
              placeholder="https://my.service/sched/manifest.json"
              value={url}
              onValueChange={(value: string) => setUrl(value)}
            />
          </Field>
        ) : null}

        {type === 'docker' ? (
          <Field name="source-image">
            <FieldLabel htmlFor="source-image">Image</FieldLabel>
            <Input id="source-image" autoComplete="off" placeholder="my/jobs:latest" value={image} onValueChange={(value: string) => setImage(value)} />
          </Field>
        ) : null}

        {type === 'process' ? (
          <Field name="source-file">
            <FieldLabel htmlFor="source-file">Manifest file path</FieldLabel>
            <Input id="source-file" autoComplete="off" placeholder="C:/jobs/manifest.json" value={file} onValueChange={(value: string) => setFile(value)} />
          </Field>
        ) : null}

        {type === 'ssh' ? (
          <>
            <Field name="source-host">
              <FieldLabel htmlFor="source-host">Host</FieldLabel>
              <Input id="source-host" autoComplete="off" placeholder="box.example" value={host} onValueChange={(value: string) => setHost(value)} />
            </Field>
            <Field name="source-file">
              <FieldLabel htmlFor="source-file">Manifest file path</FieldLabel>
              <Input id="source-file" autoComplete="off" placeholder="/opt/jobs/manifest.json" value={file} onValueChange={(value: string) => setFile(value)} />
            </Field>
            <Field name="source-key-env">
              <FieldLabel htmlFor="source-key-env">Key from env (secret name)</FieldLabel>
              <Input id="source-key-env" autoComplete="off" placeholder="SSH_KEY_BOX" value={keyFromEnv} onValueChange={(value: string) => setKeyFromEnv(value)} />
            </Field>
          </>
        ) : null}

        {type === 'internal' ? (
          <Field name="source-provider">
            <FieldLabel htmlFor="source-provider">Provider (optional, defaults to the source id)</FieldLabel>
            <Input id="source-provider" autoComplete="off" placeholder="my-provider" value={provider} onValueChange={(value: string) => setProvider(value)} />
          </Field>
        ) : null}

        {type === 'mcp' ? (
          <Field name="source-server" className="w-full">
            <FieldLabel htmlFor="source-server">MCP server config (JSON)</FieldLabel>
            <textarea
              id="source-server"
              className="h-28 w-full rounded-[10px] border border-input bg-background px-3 py-2 font-mono text-sm text-foreground"
              value={serverJson}
              onInput={(e: { currentTarget: { value: string } }) => setServerJson(e.currentTarget.value)}
            />
          </Field>
        ) : null}

        {formError ? <Alert data-testid="sources-create-error">{formError}</Alert> : null}
        <DialogActions>
          <Button type="button" variant="default" size="md" onClick={() => nav.go('sources')}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="md" disabled={busy}>
            Create source
          </Button>
        </DialogActions>
      </form>
    </CreateDialog>
  );
}
