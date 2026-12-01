/** Human launch flags; retain positional command/project arguments. */
export function launchOptions(input:string[]){
 const args=[...input];
 if(args.includes('--yolo')&&args.includes('--no-yolo'))throw Error('Choose either --yolo or --no-yolo');
 const plain=args.includes('--plain'),nativeRequested=args.includes('--native'),yolo=args.includes('--yolo');
 return {args:args.filter(arg=>!['--plain','--native','--yolo','--no-yolo'].includes(arg)),plain,nativeRequested,yolo};
}
