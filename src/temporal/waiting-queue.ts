const suffix='-waiting';
export const waitingTaskQueue=(taskQueue:string)=>taskQueue+suffix;
export const isWaitingTaskQueue=(taskQueue:string)=>taskQueue.endsWith(suffix);
