import React, { useState } from 'react';

// Keep provider order intact. The engine uses the original index, including zero, for adoption.
export default function GenerationOutputs({ job, label, onUse, children }) {
  const [selection, setSelection] = useState(0);
  if (job.status !== 'completed' || !job.result) return null;
  const outputs = Array.isArray(job.result.outputs) && job.result.outputs.length ? job.result.outputs : [job.result];
  const index = selection < outputs.length ? selection : 0;
  const output = outputs[index];
  const multiple = outputs.length > 1;
  const applyOutput = () => multiple ? onUse(job, index) : onUse(job);
  return <>
    {multiple && <label className="generation-output-picker">选择{label}候选
      <select aria-label={`切换${label}候选`} value={index} onChange={event => setSelection(Number(event.target.value))}>
        {outputs.map((_, i) => <option key={i} value={i}>{label}候选 {i + 1} / {outputs.length}</option>)}
      </select>
    </label>}
    {output?.path && <React.Fragment key={`${index}:${output.path}`}>{children(output, applyOutput)}</React.Fragment>}
  </>;
}
