/**
 * Splits a list option's value on commas and whitespace. PowerShell turns an unquoted `a,b,c` into an array that npm's
 * crucible.ps1 shim forwards as "a b c" or as separate arguments (public #44), so every list option accepts all of those forms.
 */
export const splitList=(value:string|undefined)=>value?.split(/[\s,]+/).filter(Boolean)??[];

/** The first item that is not one of the allowed names, or undefined. */
export const unknownListItem=(items:readonly string[],allowed:readonly string[])=>items.find(item=>!allowed.includes(item));
