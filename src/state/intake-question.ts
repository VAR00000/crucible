/** What the page and the chat say of a request that went from planning to work without another word from the owner. */
export const startedByItself='Started by itself: the request says what to build, and no question was open.';
export const stopWords=(title:string)=>`To stop it, say in the superagent chat: cancel "${title}".`;

/** Words that ask for the work itself. A bare "yes" or "skip" answers whatever was asked. */
export function isStartWord(message:string|undefined):boolean{
 return isGoAhead(message)&&!/^\s*(yes|skip)\b/i.test(message!);
}

/** A bare go-ahead to a suggested route or scope line ("proceed", "skip", "go"): it asks for the work to be carried out. */
export function isGoAhead(message:string|undefined):boolean{
 return /^\s*(proceed|skip|go( ahead)?|start( it)?|yes|do it|just do it)[\s.!,]*$/i.test(message??'');
}
