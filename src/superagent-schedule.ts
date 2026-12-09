export interface ScheduleInput {name:string;registration:string;cron?:string;at?:string;note?:string}
export interface SuperagentSchedule extends ScheduleInput {paused:boolean;nextRun:string|null;lastRun:string|null}

function cronField(field:string,min:number,max:number,sunday=false){
  const values=new Set<number>();
  const last=sunday?7:max;
  for(const term of field.split(',')){
    const parts=/^(\*|\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(term);
    if(!parts||parts[1]==='*'&&parts[2])throw Error('Invalid cron field. Use numbers, *, ranges, lists and steps.');
    const first=parts[1]==='*'?min:Number(parts[1]);
    const end=parts[2]!==undefined?Number(parts[2]):parts[1]==='*'||parts[3]!==undefined?last:first;
    const step=Number(parts[3]??1);
    if(first<min||end<first||end>last||step<1||step>last-min+1)throw Error('A cron field is outside its allowed range.');
    for(let value=first;value<=end;value+=step)values.add(sunday&&value===7?0:value);
  }
  return {values,sorted:[...values].sort((a,b)=>a-b),wildcard:field.startsWith('*')};
}

/** Five-field local schedules use UTC. In a restricted day pair either the day of month or the weekday may match. */
export function nextCronTime(expression:string,after:number):number {
  const fields=expression.trim().split(/\s+/);
  if(fields.length!==5||expression.length>256)throw Error('A cron expression needs five fields: minute, hour, day, month, weekday (UTC).');
  const minute=cronField(fields[0]!,0,59),hour=cronField(fields[1]!,0,23),day=cronField(fields[2]!,1,31);
  const month=cronField(fields[3]!,1,12),weekday=cronField(fields[4]!,0,6,true);
  const date=new Date(after);
  date.setUTCHours(0,0,0,0);
  // The longest gap between leap days is eight years.
  for(let offset=0;offset<=8*366;offset++,date.setUTCDate(date.getUTCDate()+1)){
    if(!month.values.has(date.getUTCMonth()+1))continue;
    const monthDay=day.values.has(date.getUTCDate()),weekDay=weekday.values.has(date.getUTCDay());
    if(!(day.wildcard||weekday.wildcard?monthDay&&weekDay:monthDay||weekDay))continue;
    for(const h of hour.sorted)for(const m of minute.sorted){
      const time=date.getTime()+(h*60+m)*60_000;
      if(time>after)return time;
    }
  }
  throw Error('This cron expression has no possible run time.');
}

export function firstScheduleTime(input:ScheduleInput,now:number) {
  if((input.cron===undefined)===(input.at===undefined))throw Error('Choose exactly one of --cron or --at.');
  if(input.cron!==undefined)return nextCronTime(input.cron,now);
  const at=input.at!,time=Date.parse(at),day=at.slice(0,10),midnight=new Date(day+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(at)||
    !Number.isFinite(time)||time<=now||!Number.isFinite(midnight.getTime())||midnight.toISOString().slice(0,10)!==day)
    throw Error('Use a future ISO 8601 time with Z or an explicit UTC offset for --at.');
  return time;
}
