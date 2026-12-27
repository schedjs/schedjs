import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '../../../../packages/registry/items/button/react/button.js';
import { Input, InputGroup } from '../../../../packages/registry/items/input/react/input.js';
import { DialogActions } from './dialog.js';

/** One-time plaintext: keys and trigger tokens both show a secret once, inside the create dialog. */
export function IssuedSecret({ title, plaintext, onClose }: { title: string; plaintext: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    if (typeof navigator.clipboard?.writeText !== 'function') return;
    try {
      await navigator.clipboard.writeText(plaintext);
      setCopied(true);
    } catch {
      /* clipboard denied — the secret stays visible for manual copy */
    }
  }

  return (
    <div data-testid="issued-secret-panel" role="alert" className="flex flex-col gap-4">
      <p className="text-[13px] leading-5 text-muted-foreground">{title}</p>
      <InputGroup className="h-10 bg-background pr-1.5">
        <Input readOnly value={plaintext} aria-label="Secret" className="font-mono text-sm" />
        <Button
          type="button"
          variant="default"
          size="icon-sm"
          aria-label="Copy to clipboard"
          title={copied ? 'Copied' : 'Copy to clipboard'}
          onClick={() => void copy()}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </InputGroup>
      <p className="text-[13px] leading-5 text-muted-foreground">
        Do not share this secret with others, or expose it in client-side code. It is not shown again.
      </p>
      <DialogActions>
        <Button type="button" variant="default" size="md" onClick={onClose}>
          Close
        </Button>
      </DialogActions>
    </div>
  );
}
