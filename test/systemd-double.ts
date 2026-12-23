/** A stand-in for systemctl --user and loginctl: it remembers which timers are enabled and active. */
export function systemdDouble(){
  const double={session:true,linger:false,lingerAllowed:true,refuseEnable:false,
    enabled:new Set<string>(),active:new Set<string>(),calls:[] as string[],
    run(command:string,args:string[]):{ok:boolean;text:string}{
      double.calls.push([command,...args].join(' '));
      const done=(ok:boolean,text='')=>({ok,text});
      if(command==='loginctl'){
        if(args[0]==='show-user')return done(true,'Linger='+(double.linger?'yes':'no'));
        double.linger||=double.lingerAllowed;
        return done(double.lingerAllowed);
      }
      if(command!=='systemctl'||args[0]!=='--user')throw Error('Unexpected command '+command+' '+args.join(' '));
      if(!double.session)return done(false);
      const verb=args[1],unit=args.at(-1)!,now=args.includes('--now');
      if(verb==='is-enabled')return done(double.enabled.has(unit));
      if(verb==='is-active')return done(double.active.has(unit));
      if(verb==='enable'){
        if(double.refuseEnable)return done(false);
        double.enabled.add(unit);
        if(now)double.active.add(unit);
      }
      if(verb==='disable'){double.enabled.delete(unit);if(now)double.active.delete(unit);}
      if(verb==='restart'||verb==='start')double.active.add(unit);
      if(verb==='stop')double.active.delete(unit);
      return done(true);
    }};
  return double;
}
