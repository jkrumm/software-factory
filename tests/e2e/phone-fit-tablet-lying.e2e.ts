import { phoneFitSuite, tabletTouchSuite } from './phone-fit-suite.ts'
import { TABLETS } from './touch.ts'

phoneFitSuite('tablet-lying')
tabletTouchSuite(TABLETS[0])
