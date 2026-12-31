import { useEffect, useState, type FormEvent } from 'react';
import { buildWorkItemDraft, buildWorkItemPatch } from '../workspace';
import type {
  AnyWorkItem,
  ApiError,
  Feature,
  FieldOption,
  OptionField,
  WorkItemKind,
} from '../types/domain';
import { CollaborationPanel } from './CollaborationPanel';
import { WorkItemFields } from './WorkItemFields';

interface InlineFullEditorProps {
  kind: WorkItemKind;
  item: AnyWorkItem;
  initialDescription?: string;
  features: Feature[];
  fieldOptions: Record<string, FieldOption[]>;
  isBoard?: boolean;
  onLoadLiveStatusOptions: (kind: WorkItemKind, key: string) => Promise<FieldOption[]>;
  onOptionQuery: (field: OptionField, query: string) => void;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
  onDelete: () => Promise<void>;
  onCancel: () => void;
}

export function InlineFullEditor({
  kind,
  item,
  initialDescription,
  features,
  fieldOptions,
  isBoard = false,
  onLoadLiveStatusOptions,
  onOptionQuery,
  onSave,
  onDelete,
  onCancel,
}: InlineFullEditorProps) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    buildWorkItemDraft(kind, item, {}, initialDescription)
  );
  const [liveStatusOptions, setLiveStatusOptions] = useState<FieldOption[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    onLoadLiveStatusOptions(kind, item.key)
      .then((opts) => {
        if (active && opts.length > 0) {
          setLiveStatusOptions(opts);
        }
      })
      .catch(() => {
        // Fall back silently to static statuses
      });
    return () => {
      active = false;
    };
  }, [item.key, kind, onLoadLiveStatusOptions]);

  const handleFieldChange = (name: string, value: string) => {
    setValues((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const payload = buildWorkItemPatch(kind, values, item);
      await onSave(payload);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setSaving(false);
    }
  };

  const validOptions = error?.details?.validOptions ?? [];
  const errorField = error?.details?.field ?? '';

  return (
    <div
      className={isBoard ? 'board-card-detail' : 'tile-detail'}
      onClick={(e) => e.stopPropagation()}
    >
      <form className="inline-editor-form" onSubmit={(e) => void handleSubmit(e)}>
        {error && (
          <div className="inline-error" role="alert">
            <div>{error.message}</div>
            {validOptions.length > 0 && errorField && (
              <div className="option-chips">
                {validOptions.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    className="option-chip"
                    onClick={() => handleFieldChange(errorField, opt)}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="inline-editor-grid">
          <WorkItemFields
            kind={kind}
            values={values}
            features={features}
            fieldOptions={fieldOptions}
            liveStatusOptions={liveStatusOptions}
            prefix={`inline-${kind}-${item.id}`}
            inlineLayout
            onChange={handleFieldChange}
            onOptionQuery={onOptionQuery}
          />
        </div>

        <div className="inline-footer">
          <div className="inline-footer-left">
            <button
              type="button"
              className="btn btn-danger btn-xs"
              onClick={() => void onDelete()}
              disabled={saving}
            >
              Delete
            </button>
            {item.external_url && (
              <a
                className="btn btn-ghost btn-xs"
                href={item.external_url}
                target="_blank"
                rel="noreferrer"
              >
                Open source ↗
              </a>
            )}
          </div>
          <div className="inline-footer-right">
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              onClick={onCancel}
              disabled={saving}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary btn-xs" disabled={saving}>
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </div>
      </form>

      <CollaborationPanel kind={kind} itemId={item.id} />
    </div>
  );
}
