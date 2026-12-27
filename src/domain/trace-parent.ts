/** The trace a created trace is listed under: the one it names, else its first source. */
export function parentTraceId(trace: { readonly sourceTraceIds?: readonly string[]; readonly parameters?: Readonly<Record<string, unknown>> | null }): string | undefined {
  const named = trace.parameters?.['parentTraceId'];
  return typeof named === 'string' && trace.sourceTraceIds?.includes(named) ? named : trace.sourceTraceIds?.[0];
}
