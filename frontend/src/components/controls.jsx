import { useId } from 'react';
import { ChevronDown } from 'lucide-react';

export function Button({ variant = 'secondary', icon: Icon, className = '', children, ...props }) {
  const classes = className ? `ui-button ui-button--${variant} ${className}` : `ui-button ui-button--${variant}`;
  return (
    <button type="button" className={classes} {...props}>
      {Icon && <Icon size={16} aria-hidden="true" />}
      {children}
    </button>
  );
}

export function Select({ label, options, value, onChange }) {
  const id = useId();

  return (
    <div className="ui-field">
      <label htmlFor={id}>{label}</label>
      <div className="ui-select">
        <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
        <ChevronDown size={16} aria-hidden="true" />
      </div>
    </div>
  );
}

export function CompactSelect({ compact = true, className = '', children, ...props }) {
  return (
    <span className={className ? `kit-select-wrap ${className}` : 'kit-select-wrap'}>
      <select className={compact ? 'kit-select kit-select--compact' : 'kit-select'} {...props}>
        {children}
      </select>
      <ChevronDown size={13} className="kit-select-chevron" aria-hidden="true" />
    </span>
  );
}

export function Switch({ label, description, checked, onChange, disabled = false }) {
  const id = useId();
  const descId = useId();
  return (
    <div className="kit-switch">
      <div className="kit-switch-text">
        <label htmlFor={id} className="kit-switch-label">{label}</label>
        {description && <span id={descId} className="kit-switch-desc">{description}</span>}
      </div>
      <span className="kit-switch-control">
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled}
          aria-describedby={description ? descId : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="kit-switch-track" aria-hidden="true">
          <span className="kit-switch-thumb" />
        </span>
      </span>
    </div>
  );
}

export function SegmentedControl({ label, options, value, onChange }) {
  return (
    <div className="kit-segmented" role="group" aria-label={label}>
      {options.map(({ id, label: optionLabel, icon: Icon, disabled }) => (
        <button
          key={id}
          type="button"
          className="kit-segmented-option"
          aria-pressed={value === id}
          disabled={disabled}
          onClick={() => onChange(id)}
        >
          {Icon && <Icon size={14} aria-hidden="true" />}
          {optionLabel}
        </button>
      ))}
    </div>
  );
}

export function SettingsGroup({ title, children }) {
  return (
    <section className="kit-settings-group">
      {title && <h3 className="kit-settings-group-title">{title}</h3>}
      <div className="kit-settings-list">{children}</div>
    </section>
  );
}

export function SettingsRow({ children, inline = false }) {
  return (
    <div className={inline ? 'kit-settings-row kit-settings-row--inline' : 'kit-settings-row'}>
      {children}
    </div>
  );
}

export function Badge({ tone = 'neutral', children }) {
  return <span className={`kit-badge kit-badge--${tone}`}>{children}</span>;
}

export function Kbd({ children }) {
  return <kbd className="kit-kbd">{children}</kbd>;
}

export function Status({ tone, icon: Icon, children }) {
  return (
    <span className={'ui-status ui-status--' + tone}>
      <Icon size={16} aria-hidden="true" />
      {children}
    </span>
  );
}
