import { type Filer, FILER_HEADER, filerOfHeader } from '@software-factory/contract'

/** The session a command-line write says it comes from; undefined when the request says none. */
export const callerFilerOf = (request: Request): Filer | undefined => filerOfHeader(request.headers.get(FILER_HEADER))
