// Keep both attempts on the real transport path. Shorten only the interval between them.
export function interceptors() {
  return { outbound: [{
    scheduleActivity(input, next) {
      const { retry } = input.options;
      if (retry?.maximumAttempts !== 2 || !['executeInvocation', 'stopInvocation'].includes(input.activityType)) {
        return next(input);
      }
      return next({ ...input, options: { ...input.options, retry: { ...retry, initialInterval: 100 } } });
    },
  }] };
}
