import { isDeepStrictEqual } from 'node:util';
import { processIdentity } from '../platform/process-identity.ts';
import { isPublicationReservationOwner } from '../state/repository-ownership.ts';

export function publicationOwnership(document, expectedRoute) {
  const selected = document?.admission === 'temporal';
  const route = selected ? document : document?.route;
  if (!isDeepStrictEqual(route, expectedRoute)) {
    throw new Error('Publication does not match the selected Temporal route');
  }
  return { route, reservation: selected ? null : document };
}

export function reservePublication(database, reservation, route) {
  if (route) {
    database.prepare('UPDATE ownership SET document=? WHERE id=1').run(JSON.stringify({ ...reservation, route }));
  } else {
    database.prepare('INSERT INTO ownership VALUES (1, ?)').run(JSON.stringify(reservation));
  }
}

export function clearPublication(database, reservation) {
  if (!reservation) return;
  if (reservation.route) {
    database.prepare('UPDATE ownership SET document=? WHERE id=1').run(JSON.stringify(reservation.route));
  } else {
    database.prepare('DELETE FROM ownership WHERE id=1').run();
  }
}

export function recordPublicationOutcome(database, execution, outcome, reservation) {
  if (!database.isTransaction) throw new Error('Publication outcome needs an ownership transaction');
  database.exec('CREATE TABLE IF NOT EXISTS temporal_publication_outcomes (workflow_id TEXT NOT NULL, run_id TEXT NOT NULL, document TEXT NOT NULL, PRIMARY KEY(workflow_id, run_id))');
  database.prepare('INSERT OR IGNORE INTO temporal_publication_outcomes VALUES (?, ?, ?)')
    .run(execution.workflowId, execution.runId, JSON.stringify(outcome));
  clearPublication(database, reservation);
}

export function publicationGoalClosed(database, execution) {
  return database.prepare("SELECT 1 FROM sqlite_schema WHERE name='temporal_publication_outcomes' AND type='table'").get() &&
    database.prepare('SELECT 1 FROM temporal_publication_outcomes WHERE workflow_id=? AND run_id=?')
      .get(execution.workflowId, execution.runId);
}

export function jointPublicationExpired(reservation) {
  if (reservation?.effect?.kind !== 'temporal-delivery' || !Number.isFinite(reservation.integration?.expiresAt)) return false;
  return reservation.integration.expiresAt <= Date.now() || isPublicationReservationOwner(reservation.owner) &&
    processIdentity(reservation.owner.pid) !== reservation.owner.identity;
}
