import { isDeepStrictEqual } from 'node:util';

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
