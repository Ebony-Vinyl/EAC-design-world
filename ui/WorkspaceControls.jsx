import React from 'react';
import { LoaderCircle } from 'lucide-react';

export function Button({ icon: Icon = null, children = null, variant = 'secondary', className = '', busy = false, disabled = false, ...props }) {
  return <button className={`button ${variant} ${className}`} disabled={busy || disabled} {...props}>
    {busy ? <LoaderCircle size={15} className="spin" /> : Icon && <Icon size={15} />}
    {children}
  </button>;
}

export function Empty({ icon: Icon, title, description, action = null }) {
  return <div className="empty"><Icon size={27} strokeWidth={1.4} /><strong>{title}</strong>{description && <p>{description}</p>}{action}</div>;
}
