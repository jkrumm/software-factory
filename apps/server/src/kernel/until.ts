export { readUntil } from '@software-factory/contract'

/** A setting in force with an end, as a read lists it. */
export interface TimedSetting {
  /** the setting's name in the env file */
  name: string
  value: string
  until: Date
  /** what the factory does until then, as a title */
  holds: string
}
