import {deprecatePatch} from '@temporalio/workflow';

/**
 * Step 1 of retiring a replay marker (#990, "Workflow layout and versioning" in the development docs): the workflow keeps only
 * the patched path and marks the id deprecated. Call it exactly where `patched(id)` was evaluated, under the same conditions,
 * so a history that recorded the marker still meets the command at the same point. A history from before the marker existed
 * no longer replays, and the replay check of `crucible update` blocks the update while such a goal is open.
 * The next release deletes these calls.
 */
export function retiredPatch(id:string):true{
  deprecatePatch(id);
  return true;
}
