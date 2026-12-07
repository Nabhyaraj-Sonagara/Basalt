import { Button } from '@basalt/ui';
import { toast } from '../lib/store';

/** A text field that saves when it loses focus or Enter is pressed. */
export function TextSetting({ value, onSave, placeholder, label }: { value: string; onSave: (v: string) => void; placeholder?: string; label: string }) {
  return (
    <input
      className="setting-input"
      aria-label={label}
      defaultValue={value}
      key={value}
      placeholder={placeholder}
      onBlur={(e) => e.target.value !== value && onSave(e.target.value.trim())}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

/** A command or snippet with a Copy button. */
export function CopyBlock({ text }: { text: string }) {
  return (
    <div className="copy-block">
      <pre>{text}</pre>
      <Button size="sm" variant="quiet" onClick={() => void navigator.clipboard.writeText(text).then(() => toast({ tone: 'success', title: 'Copied' }, 1500))}>
        Copy
      </Button>
    </div>
  );
}
