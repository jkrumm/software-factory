import { ChartCard } from 'basalt-ui/charts'
import { CardGrid, Section } from 'basalt-ui/page'
import tokens from '@/basalt.tokens'
import { SERIES } from '@/components/kit/series'
import { TimeChart } from '@/components/kit/time-chart'
import { Part } from '@/components/overview/part'
import { pctWords } from '@/lib/capacity'
import { LANGUAGE } from '@/lib/language.gen'
import { levelHeight } from '@/lib/throughput'
import { useMiniHostReading } from '@/queries/now'

const NO_MINUTE = 'The host loop recorded no minute in the last 24 hours.'
const pressureWords = (level: number): string => (level >= 2 ? 'Critical' : level >= 1 ? 'Warning' : 'Normal')

/** The mini's processor, memory and memory pressure over the last 24 hours. */
export default function MiniHost() {
  const reading = useMiniHostReading()
  return (
    <Section title="Processor and memory in the last 24 hours">
      <Part name="place-host" reading={reading} height={228}>
        {({ points, pressure, cpuNow, memoryNow }) => (
          <CardGrid min="regular">
            <ChartCard
              title="CPU busy"
              height="short"
              info={[LANGUAGE['cpu busy']]}
              figure={{ value: pctWords(cpuNow), period: 'now' }}
              empty={{ cause: NO_MINUTE, when: () => points.length === 0 }}
              chart={(box) => (
                <TimeChart
                  name="CPU busy on the mini"
                  height={box.height}
                  data={points}
                  at={(point) => point.at}
                  series={[
                    { key: 'cpu', name: 'CPU busy', color: tokens.series.console.s1, value: (point) => point.cpu },
                  ]}
                  format={(value) => pctWords(value)}
                />
              )}
            />
            <ChartCard
              title="Memory used"
              height="short"
              info={[LANGUAGE['memory used']]}
              figure={{ value: pctWords(memoryNow), period: 'now' }}
              empty={{ cause: NO_MINUTE, when: () => points.length === 0 }}
              chart={(box) => (
                <TimeChart
                  name="Memory used on the mini"
                  height={box.height}
                  data={points}
                  at={(point) => point.at}
                  series={[{ key: 'memory', name: 'Memory used', color: SERIES.ink, value: (point) => point.memory }]}
                  format={(value) => pctWords(value)}
                />
              )}
            />
            <ChartCard
              title="Memory pressure"
              height="short"
              info={[LANGUAGE['memory pressure']]}
              empty={{ cause: NO_MINUTE, when: () => pressure.length === 0 }}
              chart={(box) => (
                <TimeChart
                  name="Memory pressure on the mini"
                  height={box.height}
                  data={pressure}
                  at={(point) => Date.parse(point.at)}
                  series={[
                    {
                      key: 'pressure',
                      name: 'Pressure',
                      color: SERIES.warn,
                      value: (point) => levelHeight(point.pressureLevel),
                      area: true,
                    },
                  ]}
                  format={pressureWords}
                  ticks={[0, 1, 2]}
                />
              )}
            />
          </CardGrid>
        )}
      </Part>
    </Section>
  )
}
