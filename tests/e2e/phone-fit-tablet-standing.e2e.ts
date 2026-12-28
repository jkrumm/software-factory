import { phoneFitSuite, standingDocumentSuite, tabletTouchSuite } from './phone-fit-suite.ts'
import { TABLETS } from './touch.ts'

phoneFitSuite('tablet-standing')
tabletTouchSuite(TABLETS[1])
standingDocumentSuite()
