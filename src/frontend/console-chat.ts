import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import {setTimeout} from 'node:timers/promises';
import {assertRunnerNativeEnvironment} from '../agents/chat.ts';
import {ensureTemporalRoute} from '../project/temporal-route.ts';
import type {Project} from '../project/project.ts';
import type {FactoryStore,Intake} from '../store.ts';
import {delegateSelectedTemporalIntake,processTemporalConsoleTurn} from '../work/temporal-delegation.ts';

/** This console starts a plan on /implement alone, so a settled plan here waits for that also when the planner would start it. */
export function awaitsImplement(store: FactoryStore, intake: Intake): Intake {
  if (!intake.ready || !intake.start || intake.pending || intake.temporalAdmission || intake.startWait || intake.ownerStart === 'command') return intake;
  const messages = intake.messages.map((message, index) => index === intake.messages.length - 1 && message.role === 'assistant'
    ? { ...message, ownerPending: true } : message);
  return store.updateIntake(intake.id, intake.revision, { start: false, deliveryStartAt: undefined, messages });
}

export async function chat(store: FactoryStore, project: Project, state: string, cli: string, id?: string, yolo?:boolean): Promise<void> {
  assertRunnerNativeEnvironment(store);
  store.registerProject(project);
  ensureTemporalRoute(store, project);
  let intake = id ? store.intake(id) : undefined;
  if (intake && intake.project !== project.id) throw new Error('Conversation belongs to another project');
  if (intake?.native) throw new Error('Reopen the retained conversation in its native frontend');
  const temporalStatus = await import('../work/temporal-assignment-status.ts');
  const controller = new AbortController();
  const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  let closed = false;
  const ended = new Promise<undefined>(resolve => {
    terminal.once('close', () => { closed = true; controller.abort(); resolve(undefined); });
  });
  const showStatus = async () => {
    const current = intake && store.intake(intake.id);
    const execution = current && await temporalStatus.temporalConversationStatus(store, current.id, address);
    console.log(JSON.stringify(execution ?? current ?? {}, null, 2));
  };
  const requestControl = async (message: string) => {
    {
      if (!intake) throw new Error('This conversation has no delegated goal');
      const kind = message.slice(1) as 'pause' | 'resume' | 'cancel';
      if (kind === 'cancel') {
        console.log(JSON.stringify(await temporalStatus.requestTemporalControl(store, intake.id, address, { kind })));
        return;
      }
      const status = await temporalStatus.temporalConversationStatus(store, intake.id, address);
      const revision = status && 'control' in status ? (status.control as { controlRevision?: number })?.controlRevision : undefined;
      if (revision === undefined) throw new Error('An observed Temporal control revision is required');
      console.log(JSON.stringify(await temporalStatus.requestTemporalControl(store, intake.id, address,
        { kind, expectedRevision: revision, updateId: randomUUID() })));
    }
  };
  terminal.on('line', line => {
    if (!intake?.pending) return;
    const message = line.trim();
    if (['/pause', '/resume', '/cancel'].includes(message)) void requestControl(message).catch(error => console.error(String(error)));
    else if (message === '/status') void showStatus().catch(error => console.error(String(error)));
    else if (message === '/exit') terminal.close();
    else if (message) console.error('The current turn is pending. /pause, /resume, /cancel, /status and /exit are available.');
  });
  const show = (item: Intake) => {
    console.log(`\nConversation ${item.id}, revision ${item.revision}`);
    const response = item.messages.at(-1);
    if (response?.role === 'assistant') console.log(response.content);
    if (item.lastError) console.error(item.lastError);
    if (item.ready && !item.job && !item.temporalAdmission) console.log('When you want implementation to begin, enter /implement.');
    if (item.job) {
      const jobs = store.conversationJobs(item), status = store.goalStatus(item.id);
      console.log(`Delegated goal: ${status.phase}; ${status.delivered} changes delivered, ${status.completed} results completed, ${status.total} outcomes total.`);
      if (status.delivery) console.log(`Verified goal candidate: ${status.delivery.candidate}`);
      for(const result of status.results??[])console.log(`Verified result ${result.job}: ${result.report.summary}`);
      for (const job of jobs) console.log(`${job.id}: ${job.outcome} (${job.phase})`);
      console.log('Ask for status, corrections, pause, resume or cancellation here; /new starts another intake.');
    }
  };
  console.log('Discuss the goal here. /implement delegates the settled brief; /exit leaves authorized work running.');
  try {
    if (intake && !intake.pending) show(intake = awaitsImplement(store, intake));
    while (!closed) {
      if (intake?.pending) {
        try { intake = awaitsImplement(store, await processTemporalConsoleTurn(store, state, intake.id, controller.signal)); }
        catch (error) {
          if (closed) return;
          console.error(String(error));
          console.error('The pending turn is retained. Reopen this console to retry.');
          return;
        }
        if (closed) return;
        show(intake);
      }
      if (intake?.pending) {
        let error: string | undefined;
        while (!closed && store.intake(intake.id).pending) {
          const current = store.intake(intake.id);
          if (current.lastError && current.lastError !== error) { console.error(current.lastError); error = current.lastError; }
          await setTimeout(500);
        }
        if (closed) return;
        intake = awaitsImplement(store, store.intake(intake.id)); show(intake);
      }
      let message: string;
      try {
        const line = await Promise.race([terminal.question('\nYou> '), ended]);
        if (line === undefined) return;
        message = line.trim();
      }
      catch (error) { if (closed) return; throw error; }
      if (!message) continue;
      if (message === '/exit') return;
      if (message === '/new') { intake = undefined; continue; }
      if (message === '/status') { await showStatus(); continue; }
      try {
        if (message === '/implement' || message.toLowerCase() === 'implement') {
          if (!intake) throw new Error('Discuss a goal first');
          const current = store.intake(intake.id);
          if (current.temporalAdmission) { await showStatus(); continue; }
          try {
            const {ownerStartsPlan}=await import('../superagent/superagent-actions.ts');
            console.log(JSON.stringify(await ownerStartsPlan(state, store, current.id, false,
              () => delegateSelectedTemporalIntake(store, state, current.id, intake!.revision, yolo, false, true))));
          } catch (error) {
            const latest=store.intake(current.id);
            if(latest.revision!==intake.revision)show(latest);
            throw error;
          } finally { intake=store.intake(current.id); }
        } else if (['/pause', '/resume', '/cancel'].includes(message)) {
          await requestControl(message);
        } else {
          if (intake && store.intake(intake.id).temporalAdmission) {
            throw new Error('Use the execution controls for the delegated goal or /new for another planning conversation');
          }
          intake = intake ? store.requestIntakeMessage(intake.id, message) : store.createIntake(project.id, message, {projectConfigFile:project.configFile});
          console.log(`Retained conversation ${intake.id}; the orchestrator will answer when capacity is available.`);
        }
      } catch (error) { console.error(String(error)); }
    }
  } finally { terminal.close(); }
}
