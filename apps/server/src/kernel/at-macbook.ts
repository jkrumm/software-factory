/** Whether an Errand is done at the MacBook: the group `macbook` of Yours. */
export const atMacbook = (need: string | null, host: string | null): boolean =>
  need !== 'approval' && (need === 'secret' || need === 'place' || host === 'macbook')
