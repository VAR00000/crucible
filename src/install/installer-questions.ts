import {readFileSync} from 'node:fs';
import {isAbsolute, join, resolve} from 'node:path';
import {parse} from 'yaml';
import {BACKEND_ROLES, CLI_BACKENDS, parseBackendLayer, resolveBackendConfiguration, sameBackendBinding,
  triageBindings, type BackendBinding, type CliBackend} from '../agents/backend-config.ts';
import {parseDashboardConfig} from '../platform/dashboard-auth.ts';
import {distributionRoot, type DashboardSettings, type InstallAnswers, type TemporalSettings} from '../platform/installation-profile.ts';
import {parseParallelism} from '../project/project.ts';
import {setupTracker,setupTrackerAnswer} from '../project/tracker.ts';

type QuestionId = keyof InstallAnswers;
const questionIds: QuestionId[] = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9', 'Q10', 'Q11', 'Q13', 'Q14', 'Q15', 'Q16'];
type Role = typeof BACKEND_ROLES[number];
interface Question {id: QuestionId; ask: string; explain: string; default: unknown; default_explain: string; input: string}
export interface Catalog {
  present: boolean;
  signedIn: boolean;
  models: {id: string; reasoning: string[]}[];
}
export type Catalogs = Record<CliBackend, Catalog>;
const backendOrder = ['codex', 'copilot', 'claude'] as const;
const roleNames: Record<Role,string> = {
  orchestrator: 'the person planning and coordinating the work', developer: 'the person making changes',
  verifier: 'the person checking changes', triage: 'the person deciding what to do when work gets stuck',
  rulingReview: 'the person checking that decision',
};
// One rule for every CLI (#784): planning roles and the Developer get the CLI's general coding model, and the
// Verifier gets its strongest review model. Each list must have a bundled price (src/checks/cost-budget.ts).
const claudeOpus = ['claude-opus-5-6', 'claude-opus-5-5', 'opus'];
const openAIReview = ['gpt-6.3-astra', 'gpt-6.2-astra'];
const openAIGeneral = ['gpt-6.2-sol', 'gpt-6.1-sol'];
export const productModels: Record<CliBackend, {general: string[]; review: string[]}> = {
  // Copilot model IDs use dots; GitHub does not offer GPT-6.3 Astra in Copilot, but does offer Claude models.
  copilot: {general: openAIGeneral, review: ['gpt-6.2-astra', 'claude-opus-5.6', 'claude-opus-5.5']},
  codex: {general: openAIGeneral, review: openAIReview},
  claude: {general: ['claude-sonnet-5-6', 'claude-sonnet-5-5', 'sonnet', ...claudeOpus], review: claudeOpus},
};
const reviewRoles: readonly Role[] = ['verifier'];
const claudeModel = (id: string) => /claude|opus|sonnet|fable|haiku/i.test(id);
/**
 * The same effort policy on every CLI, by model line: Claude models start at medium; any other model starts at high
 * in the Verifier role and at medium elsewhere.
 */
export function recommendedEfforts(model: string, role: Role): string[] {
  return !claudeModel(model) && reviewRoles.includes(role) ? ['high', 'xhigh', 'max', 'medium', 'low'] :
    ['medium', 'high', 'xhigh', 'max', 'low'];
}

function yaml(text: string, label: string): unknown {
  try { return parse(text, {maxAliasCount: 0}); }
  catch (error) {
    // The parser's own message quotes the file, which can hold a password.
    const at = (error as {linePos?: {line: number; col: number}[]}).linePos?.[0];
    throw Error(`Invalid YAML in ${label}${at ? ` (line ${at.line}, column ${at.col})` : ''}. Check indentation and quote paths with special characters.`);
  }
}

export function readQuestions(): Question[] {
  const document = yaml(readFileSync(join(distributionRoot, 'docs', 'install-questions.yaml'), 'utf8'), 'install-questions.yaml');
  if (!Array.isArray(document) || document.length !== questionIds.length || document.some((q, index) =>
    q?.id !== questionIds[index] || !q.ask || !q.explain || !q.input || !q.default_explain || !('default' in q)))
    throw Error('The question list is invalid. Restore docs/install-questions.yaml from this release.');
  return document;
}

function object(value: unknown, keys?: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      (keys && Object.keys(value).some(key => !keys.includes(key)))) throw Error('Use the fields listed in the question.');
  return value as Record<string, unknown>;
}

export function readAnswers(file: string, questions: Question[]): Partial<Record<QuestionId, unknown>> {
  let contents: string;
  try { contents = readFileSync(file, 'utf8'); }
  catch (error) { throw Error(`The answers file could not be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'}). Check the path and access to the file.`); }
  const values = object(yaml(contents, 'the answers file'));
  if (Object.keys(values).some(key => !questions.some(q => q.id === key)))
    throw Error('An answers key is unknown. Use the IDs in docs/install-questions.yaml.');
  return values;
}

export function preferred(cli: CliBackend, catalogs?: Catalogs, role: Role = 'orchestrator'): BackendBinding | undefined {
  const {general, review} = productModels[cli];
  const preferences = reviewRoles.includes(role) ? [...review, ...general] : general;
  if (!catalogs) return {cli, model: preferences[0]!, reasoning: recommendedEfforts(preferences[0]!, role)[0]!};
  const catalog = catalogs[cli];
  if (!catalog.present || !catalog.signedIn) return;
  // Haiku is never recommended, on any CLI that offers it.
  const models = catalog.models.filter(model => model.reasoning.length && !/haiku/i.test(model.id));
  const fallback = (id: string) => recommendedEfforts(id, role)[0]!;
  const model = preferences.map(id => models.find(item => item.id === id)).find(Boolean) ??
    models.find(item => item.reasoning.includes(fallback(item.id))) ?? models[0];
  if (model) return {cli, model: model.id,
    reasoning: recommendedEfforts(model.id, role).find(effort => model.reasoning.includes(effort)) ?? model.reasoning[0]!};
}

const explicitBinding = 'Choose a model and effort explicitly, or sign in to a tool with a recommended setup model.';

function backend(value: unknown, catalogs?: Catalogs, role?: Role): BackendBinding {
  if (typeof value === 'string' && CLI_BACKENDS.includes(value as CliBackend)) {
    const result = preferred(value as CliBackend, catalogs, role);
    if (result) return result;
    throw Error('That tool has no recommended model available. ' + explicitBinding);
  }
  if (value === undefined) throw Error('No recommended setup model is available. ' + explicitBinding);
  const layer = parseBackendLayer({default: value}, 'project');
  const result = layer.default;
  if (!result.cli || !result.model || !result.reasoning) throw Error('Enter all three fields: cli, model and reasoning.');
  return result as BackendBinding;
}

const port = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1024 || value > 65535)
    throw Error('Enter a port between 1024 and 65535.');
  return value;
};
const flag = (value: unknown) => {
  if (typeof value !== 'boolean') throw Error('Enter true or false.');
  return value;
};
const path = (value: unknown) => {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0'))
    throw Error('Enter an absolute path.');
  return resolve(value);
};
const webUrl = (value: unknown) => {
  try {
    if (typeof value !== 'string') throw Error();
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw Error();
    return url.href;
  } catch { throw Error('Enter an HTTP or HTTPS address without credentials, query or fragment.'); }
};

function temporal(value: unknown, defaults: TemporalSettings): TemporalSettings {
  if (value === 'bundled') value = {mode: value};
  const settings = object(value, ['mode', 'address', 'namespace', 'ui', 'port', 'uiPort']);
  if (settings.mode === 'bundled') {
    const frontend = port(settings.port ?? defaults.port), ui = port(settings.uiPort ?? defaults.uiPort);
    if (frontend === ui) throw Error('Choose different server and web page ports.');
    return {mode: 'bundled', address: '127.0.0.1:' + frontend, namespace: 'default',
      ui: 'http://127.0.0.1:' + ui, port: frontend, uiPort: ui};
  }
  if (settings.mode !== 'existing' || typeof settings.address !== 'string' ||
      !/^(?:[\w.-]+|\[[a-f\d:]+\]):\d{1,5}$/i.test(settings.address) ||
      Number(settings.address.split(':').at(-1)) < 1 || Number(settings.address.split(':').at(-1)) > 65535)
    throw Error('Choose bundled or give the existing service address as host:port.');
  const namespace = settings.namespace ?? 'default';
  if (typeof namespace !== 'string' || !/^[\w.-]+$/.test(namespace)) throw Error('Enter a valid Temporal namespace name.');
  return {mode: 'existing', address: settings.address, namespace, ...(settings.ui ? {ui: webUrl(settings.ui)} : {})};
}

function dashboard(value: unknown, defaults: DashboardSettings): DashboardSettings {
  if (value === 'local') value = {access: value};
  const settings = object(value, ['port', 'open', 'access', 'origin', 'logins']);
  const access = settings.access ?? defaults.access;
  if (access !== 'local' && access !== 'login' && access !== 'link') throw Error('Choose local, login or link access.');
  const result = {port: port(settings.port ?? defaults.port), open: flag(settings.open ?? defaults.open), access} as DashboardSettings;
  if (access === 'local') return result;
  const origin = new URL(webUrl(settings.origin));
  if (origin.protocol !== 'https:' || !origin.hostname.endsWith('.ts.net') || origin.pathname !== '/')
    throw Error('Enter the bare https://…ts.net origin from Tailscale Serve.');
  const parsed = parseDashboardConfig({origins: [origin.origin], tailscaleUsers: settings.logins ?? []});
  if (access === 'login' && !parsed.tailscaleUsers.length) throw Error('Enter at least one approved Tailscale login.');
  return {...result, origin: origin.origin, logins: access === 'login' ? parsed.tailscaleUsers : []};
}

export function effectiveRoles(answers: Pick<InstallAnswers,'Q4'|'Q5'>): Record<Role,BackendBinding> {
  const configuration = resolveBackendConfiguration(parseBackendLayer({default: answers.Q4, roles: answers.Q5}, 'project'),
    undefined).configuration!;
  return {...configuration.roles, ...triageBindings(configuration)};
}

const show = (value: unknown) => value === undefined ? 'choose a signed-in tool' :
  value === null ? 'skip / local only' : typeof value === 'string' ? value : JSON.stringify(value);

type CollectedAnswers = Omit<InstallAnswers, 'Q4' | 'Q6'> & Partial<Pick<InstallAnswers, 'Q4' | 'Q6'>>;
/** Where each setup decision came from, for the closing summary (#867). */
export type AnswerSource = 'asked' | 'answers file' | 'kept' | 'stopped setup' | 'default';
export type AnswerSources = Partial<Record<QuestionId, AnswerSource>>;

export async function collectAnswers(questions: Question[], supplied: Partial<Record<QuestionId, unknown>>, {
  current, resume, roots, catalogs, ask, print, separate, sources = {},
}: {
  current?: Partial<InstallAnswers>; roots: [string, string]; catalogs?: Catalogs; separate: boolean;
  /** Answers a stopped setup never applied; they replace the defaults so the next run finishes them (#867). */
  resume?: Partial<Pick<InstallAnswers, 'Q13' | 'Q14' | 'Q16'>>;
  ask?: (question: string) => Promise<string>; print: (line: string) => void;
  /** Filled with the source of each answer. */
  sources?: AnswerSources;
}): Promise<CollectedAnswers> {
  const result = {} as CollectedAnswers;
  const note = (id: QuestionId, source: AnswerSource) => { if (sources[id] !== 'asked') sources[id] = source; };
  let selectedBackend: BackendBinding | undefined;
  let recommendRoles = false;
  const candidates = catalogs ? backendOrder.flatMap(cli => preferred(cli, catalogs) ?? []) : [];
  const pick = async <T>(question: Question, fallback: unknown, read: (value: unknown) => T,
    explicit = supplied[question.id], label = question.ask, origin: AnswerSource = 'default'): Promise<T> => {
    const prompt = `${question.id}  ${label}\n${question.explain}\nEnter ${question.input}\n${question.default_explain}\nDefault: ${show(fallback)}`;
    if (explicit !== undefined || !ask) {
      try {
        const answer = read(explicit === undefined ? fallback : explicit);
        const displayed = answer === undefined ? question.id === 'Q5' ? 'inherit' : 'determined during setup' : show(answer);
        print(`${question.id}  ${label}  ${displayed}`);
        note(question.id, explicit === undefined ? origin : 'answers file');
        return answer;
      } catch (error) { throw Error(`${question.id} ${(error as Error).message}`); }
    }
    for (;;) {
      const input = (await ask(prompt)).trim();
      try {
        const answer = read(input ? yaml(input, question.id) : fallback);
        note(question.id, 'asked');
        return answer;
      }
      catch (error) { print(`${question.id} ${(error as Error).message}`); }
    }
  };
  for (const q of questions) {
    const saved = current?.[q.id];
    const kept: AnswerSource = saved === undefined ? 'default' : 'kept';
    const resumed = (id: 'Q13' | 'Q14' | 'Q16') => resume?.[id] === undefined
      ? {fallback: q.default, origin: 'default' as const} : {fallback: resume[id], origin: 'stopped setup' as const};
    switch (q.id) {
      case 'Q1': result.Q1 = await pick(q, saved ?? roots[0], path, undefined, undefined, kept); break;
      case 'Q2': result.Q2 = await pick(q, saved ?? roots[1], path, undefined, undefined, kept); break;
      case 'Q3': {
        const defaults = {...q.default as TemporalSettings};
        if (separate) { defaults.port! += 1; defaults.uiPort! += 1; }
        result.Q3 = await pick(q, saved ?? defaults, value => temporal(value, defaults), undefined, undefined, kept);
        break;
      }
      case 'Q4': {
        const available = (binding: BackendBinding | undefined) => binding &&
          (!catalogs || (catalogs[binding.cli]?.signedIn && catalogs[binding.cli].present));
        const hint = candidates.length ? ` Signed in: ${candidates.map(item => item.cli).join(', ')}.` : '';
        const fallback = available(current?.Q4) ? current?.Q4 : candidates[0];
        result.Q4 = await pick(q, fallback, value => {
          if (!catalogs && value === undefined) return;
          const binding = backend(value, catalogs);
          recommendRoles = typeof value === 'string' || (value !== current?.Q4 && value === candidates[0]);
          if (catalogs || supplied.Q4 !== undefined || value !== fallback) selectedBackend = binding;
          return binding;
        }, supplied.Q4, q.ask + hint, fallback && fallback === current?.Q4 ? 'kept' : 'default');
        break;
      }
      case 'Q5': {
        const overrides = supplied.Q5 === undefined ? undefined : object(supplied.Q5, [...BACKEND_ROLES]);
        result.Q5 = {};
        // The ruling review was removed (#970): the owner decides every triage proposal, so setup no longer asks for it.
        for (const role of BACKEND_ROLES.filter(role => role !== 'rulingReview')) {
          const defaultBinding = result.Q4;
          const inherited = defaultBinding;
          const recommended = recommendRoles && defaultBinding && role !== 'triage' ? preferred(defaultBinding.cli, catalogs, role) : undefined;
          const fallback = recommended && !sameBackendBinding(recommended, inherited as BackendBinding | undefined) ? recommended : 'inherit';
          const binding = await pick(q, current?.Q5?.[role] ?? fallback,
            value => value === 'inherit' || value === null ? undefined : backend(value, catalogs, role),
            overrides ? (overrides[role] ?? 'inherit') : undefined, q.ask.replace('{role}', roleNames[role]),
            current?.Q5?.[role] ? 'kept' : 'default');
          if (binding) result.Q5[role] = binding;
        }
        break;
      }
      case 'Q6': {
        const unattended = selectedBackend
          ? Object.values(effectiveRoles({Q4: selectedBackend, Q5: result.Q5})).some(binding => binding.cli !== 'codex')
          : Object.values(result.Q5).some(binding => binding.cli !== 'codex') || undefined;
        const fallback = current?.Q6 === true ? true : unattended;
        result.Q6 = await pick(q, fallback, value => {
          if (unattended === undefined && value === undefined) return;
          const accepted = flag(value);
          if (!accepted && unattended) throw Error('Choose unattended or select Codex for every role.');
          return accepted;
        }, undefined, undefined, current?.Q6 === true ? 'kept' : 'default');
        break;
      }
      case 'Q7': result.Q7 = await pick(q, saved ?? q.default, parseParallelism, undefined, undefined, kept); break;
      case 'Q8': result.Q8 = await pick(q, saved ?? q.default, value => {
        if (value !== 1 && value !== 2 && value !== 3) throw Error('Enter 1, 2 or 3.');
        return value;
      }, undefined, undefined, kept); break;
      case 'Q9': {
        const defaults = {...q.default as DashboardSettings};
        if (separate) defaults.port += 1;
        result.Q9 = await pick(q, saved ?? defaults, value => dashboard(value, defaults), undefined, undefined, kept);
        break;
      }
      case 'Q10': result.Q10 = await pick(q, saved ?? q.default, flag, undefined, undefined, kept); break;
      case 'Q11': result.Q11 = await pick(q, saved ?? q.default, value => {
        if (value === 'local' || value === null) return null;
        const answer = typeof value === 'string' ? setupTrackerAnswer(setupTracker(value.trim())) : null;
        if (!answer) throw Error('Enter local, a GitHub repository as owner/name, or an Azure DevOps project as https://dev.azure.com/<organization>/<project>.');
        return answer;
      }, undefined, undefined, kept); break;
      case 'Q13': {
        const {fallback, origin} = resumed('Q13');
        result.Q13 = await pick(q, fallback, value => value === null || value === 'skip' ? null : path(value), undefined, undefined, origin);
        break;
      }
      case 'Q14': {
        const {fallback, origin} = resumed('Q14');
        result.Q14 = await pick(q, fallback, flag, supplied.Q14,
          q.ask.replace('{tool}', result.Q4?.cli ?? 'the selected agent tool'), origin);
        break;
      }
      case 'Q15': result.Q15 = await pick(q, saved ?? q.default, flag, undefined, undefined, kept); break;
      case 'Q16': {
        // Owner authority is asked before any chat connects, because a connected chat cannot grant it to itself (#867).
        if (!result.Q14) { result.Q16 = 'ask'; break; }
        const {fallback, origin} = resumed('Q16');
        result.Q16 = await pick(q, fallback, value => {
          if (value === 'all' || value === 'ask') return value;
          throw Error('Enter all or ask.');
        }, undefined, undefined, origin);
        break;
      }
    }
  }
  return result;
}

/**
 * The closing summary of an installation interview: every decision, its value and where it came from, so the owner sees
 * what they agreed to and which answers no one gave (#867).
 */
export function decisionSummary(questions: Question[], answers: Partial<InstallAnswers>, sources: AnswerSources): string[] {
  const value = (id: QuestionId) => {
    const answer = answers[id];
    if (id === 'Q5') return answer && Object.keys(answer).length ? show(answer) : 'inherit';
    return answer === undefined ? 'determined during setup' : show(answer);
  };
  const lines = questions.flatMap(q => sources[q.id] ? [`${q.id}  ${q.ask.replace(/\{(?:role|tool)\}/g, '…')}  ${value(q.id)} · ${sources[q.id]}`] : []);
  const defaults = questions.filter(q => sources[q.id] === 'default').map(q => q.id);
  return ['Setup decisions (asked, answers file, kept from the current installation, stopped setup, or default)', ...lines,
    ...(defaults.length ? [`Defaults applied without an answer: ${defaults.join(', ')}. Run setup again to answer them, or add them to the answers file.`] : [])];
}
