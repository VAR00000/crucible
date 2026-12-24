/** Human launch flags; retain positional command/project arguments. */
export function launchOptions(input:string[]){
 const args=[...input];
 if(args.includes('--yolo')&&args.includes('--no-yolo'))throw Error('Choose either --yolo or --no-yolo');
 const yolo=args.includes('--yolo');
 return {args:args.filter(arg=>!['--yolo','--no-yolo'].includes(arg)),yolo};
}
