import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {validTerminal} from '../contracts/chat-cli.ts';
import {openReadOnlyDatabase} from '../platform/sqlite-read-only.ts';

/**
 * Herdr terminals of the connected superagent chats that listen to this goal, the most specific scope first. Herdr lists the goal's
 * workers under the first live one. It reads the watcher queue directly, because the superagent module sits above this one.
 */
export function connectedChatTerminals(state:string,project:string,goal:string):string[] {
  const file=join(state,'watcher','queue.sqlite');
  if(!existsSync(file))return [];
  const db=openReadOnlyDatabase(file,false);
  try{
    // A queue written before chats recorded their terminal has no column.
    if(!db.prepare("SELECT 1 FROM pragma_table_info('watch_superagent_chats') WHERE name='terminal'").get())return [];
    return db.prepare(`SELECT c.terminal,json_extract(r.document,'$.project') AS project_scope,json_extract(r.document,'$.goal') AS goal_scope
      FROM watch_superagent_chats c JOIN watch_registrations r USING(name)
      WHERE (project_scope IS NULL OR project_scope=$project) AND (goal_scope IS NULL OR goal_scope=$goal)
      ORDER BY goal_scope IS NULL,project_scope IS NULL,c.name`).all({$project:project,$goal:goal})
      .map(row=>row.terminal).filter(terminal=>typeof terminal==='string'&&validTerminal(terminal)) as string[];
  }finally{db.close();}
}
