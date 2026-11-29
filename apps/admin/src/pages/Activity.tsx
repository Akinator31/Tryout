// The activity page, from the Figma "Admin / Activity" screen: the finished
// visits that arrived over 7, 30 or 90 days, for every project or one, and
// how long they are kept. Days follow the browser's time zone.
import { Badge, Box, Flex, NativeSelect, Stack, Table, Tabs, Text } from "@chakra-ui/react";
import { useMemo, useState, type ReactNode } from "react";
import {
  activitySummary,
  browserTimeZone,
  chartScale,
  duration,
  longDay,
  outcomeShares,
  PERIODS,
  shortDay,
  type OutcomeShare,
  type Period,
} from "../activity.ts";
import { Callout } from "../components/Callout.tsx";
import { Card, Footnote } from "../components/Card.tsx";
import { DataCell, DataHeader, DataTable } from "../components/DataTable.tsx";
import { DraftField } from "../components/Fields.tsx";
import { PageHeader } from "../components/PageHeader.tsx";
import { PendingActions } from "../components/PendingActions.tsx";
import { Problem } from "../components/Problem.tsx";
import { Section } from "../components/Section.tsx";
import type { ActivityReport, VisitOutcome } from "../model.ts";
import { useActivity } from "../queries.ts";
import { DEFAULT_RETENTION_DAYS, type SettingsDocument } from "../settings/document.ts";
import { parseWhole } from "../settings/parse.ts";
import { strings } from "../strings.ts";
import { useDraft } from "../useDraft.tsx";

const A = strings.activity;

/** Largest retention the schema accepts, in days. */
const MAX_RETENTION_DAYS = 3650;

/** Each outcome's colour, in the bar and its legend. */
const OUTCOME_COLORS: Record<VisitOutcome, string> = {
  visitor_ended: "fg.success",
  time_limit: "fg.muted",
  left_queue: "fg.warning",
  start_failed: "fg.error",
  stopped: "fg.subtle",
};

/** A card with a titled header, like Section, for figures rather than fields. */
function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card as="section" aria-label={title}>
      <Box px="6" py="5" borderBottomWidth="1px" borderColor="border">
        <Text as="h2" textStyle="heading-md">
          {title}
        </Text>
      </Box>
      <Box px="6" py="5">
        {children}
      </Box>
    </Card>
  );
}

/** The period tabs and the project select, in the page header. */
function Filters(props: { days: Period; onDays: (d: Period) => void; project: string | null; onProject: (p: string | null) => void; projects: string[] }) {
  const { days, onDays, project, onProject, projects } = props;

  return (
    <Flex gap="6" align="center">
      <PendingActions />
      <Tabs.Root value={String(days)} onValueChange={(e) => onDays(Number(e.value) as Period)} variant="line" size="sm" colorPalette="brand">
        <Tabs.List aria-label={A.periods} borderBottomWidth="0">
          {PERIODS.map((d) => (
            <Tabs.Trigger key={d} value={String(d)} h="10" px="4" color="fg.muted" _selected={{ color: "fg" }}>
              {A.period(d)}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs.Root>
      <NativeSelect.Root w="200px">
        <NativeSelect.Field
          aria-label={A.project}
          value={project ?? ""}
          onChange={(e) => onProject(e.target.value || null)}
          h="10"
          borderColor="border.emphasized"
        >
          <option value="">{A.allProjects}</option>
          {projects.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
    </Flex>
  );
}

/** One day's bar; hovering or focusing it shows its figures. */
function DayBar(props: { day: ActivityReport["days"][number]; top: number; highlighted: boolean; onShow: () => void; onHide: () => void }) {
  const { day, top, highlighted, onShow, onHide } = props;
  const label = `${longDay(day.date)}: ${A.perDay.tooltip(day.visits, day.sessions)}`;

  return (
    <Flex
      flex="1"
      h="full"
      align="flex-end"
      justify="center"
      tabIndex={0}
      role="listitem"
      aria-label={label}
      onMouseEnter={onShow}
      onMouseLeave={onHide}
      onFocus={onShow}
      onBlur={onHide}
      _focusVisible={{ outline: "2px solid", outlineColor: "focusRing", outlineOffset: "2px" }}
    >
      <Box w="70%" maxW="24px" h={`${(day.visits / top) * 100}%`} bg={highlighted ? "fg" : "fg.subtle"} borderTopRadius="2px" />
    </Flex>
  );
}

/** The tooltip above the shown day. */
function DayTooltip({ day, index, count }: { day: ActivityReport["days"][number]; index: number; count: number }) {
  const center = ((index + 0.5) / count) * 100;
  const side = center > 70 ? { right: `${100 - center + 2}%` } : { left: `${center + 2}%` };

  return (
    <Box position="absolute" top="0" {...side} px="3" py="2" bg="bg.muted" borderWidth="1px" borderColor="border.emphasized" borderRadius="l2" pointerEvents="none" aria-hidden>
      <Text textStyle="text-xs" color="fg.muted">
        {longDay(day.date)}
      </Text>
      <Text textStyle="text-sm">{A.perDay.tooltip(day.visits, day.sessions)}</Text>
    </Box>
  );
}

/** Visits per day as bars over a scale, with the first, middle and last days below. */
function VisitsChart({ days }: { days: ActivityReport["days"] }) {
  const [shown, setShown] = useState<number | null>(null);
  const { top, ticks } = chartScale(Math.max(0, ...days.map((d) => d.visits)));
  const middle = Math.floor((days.length - 1) / 2);

  return (
    <Panel title={A.perDay.title}>
      <Flex gap="3">
        <Box position="relative" w="6" h="160px" aria-hidden>
          {ticks.map((t) => (
            <Text key={t} position="absolute" right="0" bottom={`${(t / top) * 100}%`} transform="translateY(50%)" textStyle="text-xs" color="fg.subtle">
              {t}
            </Text>
          ))}
        </Box>
        <Box flex="1" position="relative" h="160px">
          {ticks.map((t) => (
            <Box key={t} position="absolute" left="0" right="0" bottom={`${(t / top) * 100}%`} borderTopWidth="1px" borderColor="border" aria-hidden />
          ))}
          <Flex role="list" aria-label={A.perDay.title} position="absolute" inset="0" gap="1">
            {days.map((d, i) => (
              <DayBar key={d.date} day={d} top={top} highlighted={shown === i} onShow={() => setShown(i)} onHide={() => setShown(null)} />
            ))}
          </Flex>
          {shown !== null && <DayTooltip day={days[shown]} index={shown} count={days.length} />}
        </Box>
      </Flex>
      <Flex ms="9" mt="2" justify="space-between" textStyle="text-xs" color="fg.subtle" aria-hidden>
        <Text>{shortDay(days[0].date)}</Text>
        <Text>{shortDay(days[middle].date)}</Text>
        <Text>{shortDay(days[days.length - 1].date)}</Text>
      </Flex>
    </Panel>
  );
}

/** One outcome in the legend: its colour, label, count and share. */
function OutcomeItem({ share }: { share: OutcomeShare }) {
  return (
    <Flex as="li" gap="2" align="center">
      <Box w="2" h="2" borderRadius="1px" bg={OUTCOME_COLORS[share.outcome]} aria-hidden />
      <Text color="fg.muted">{share.label}</Text>
      <Text fontVariantNumeric="tabular-nums">{share.count}</Text>
      <Text color="fg.subtle" fontVariantNumeric="tabular-nums">
        {share.percent}%
      </Text>
    </Flex>
  );
}

/** How visits ended: one stacked bar, then its legend. */
function OutcomesCard({ outcomes }: { outcomes: ActivityReport["outcomes"] }) {
  const shares = outcomeShares(outcomes);
  const total = shares.reduce((sum, s) => sum + s.count, 0);

  return (
    <Panel title={A.ended.title}>
      <Flex h="1.5" gap="0.5" bg={total === 0 ? "bg.emphasized" : undefined} borderRadius="full" overflow="hidden" aria-hidden>
        {shares
          .filter((s) => s.count > 0)
          .map((s) => (
            <Box key={s.outcome} flex={s.count} bg={OUTCOME_COLORS[s.outcome]} />
          ))}
      </Flex>
      <Flex as="ul" mt="4" gap="8" rowGap="2" wrap="wrap" listStyleType="none">
        {shares.map((s) => (
          <OutcomeItem key={s.outcome} share={s} />
        ))}
      </Flex>
    </Panel>
  );
}

/** One project's row; zero failures are muted. */
function ProjectRow({ figures }: { figures: ActivityReport["projects"][number] }) {
  return (
    <Table.Row bg="transparent">
      <DataCell>
        <Flex gap="2" align="center">
          {figures.project}
          {figures.gpu && (
            <Badge size="sm" variant="subtle" bg="bg.emphasized" color="fg.muted" borderRadius="l1" textStyle="label-xs">
              {A.gpu}
            </Badge>
          )}
        </Flex>
      </DataCell>
      <DataCell fontVariantNumeric="tabular-nums">{figures.visits}</DataCell>
      <DataCell fontVariantNumeric="tabular-nums">{figures.sessions}</DataCell>
      <DataCell>{duration(figures.median_session_ms)}</DataCell>
      <DataCell>{duration(figures.median_wait_ms)}</DataCell>
      <DataCell fontVariantNumeric="tabular-nums">{figures.left_queue}</DataCell>
      <DataCell fontVariantNumeric="tabular-nums" muted={figures.start_failed === 0}>
        {figures.start_failed}
      </DataCell>
    </Table.Row>
  );
}

/** The figures of each project with visits in the period. */
function ProjectsTable({ projects }: { projects: ActivityReport["projects"] }) {
  const C = A.columns;

  return (
    <Card>
      <DataTable label={A.title}>
        <Table.Header>
          <Table.Row bg="transparent">
            <DataHeader>{C.project}</DataHeader>
            <DataHeader>{C.visits}</DataHeader>
            <DataHeader>{C.sessions}</DataHeader>
            <DataHeader>{C.medianSession}</DataHeader>
            <DataHeader>{C.medianWait}</DataHeader>
            <DataHeader>{C.left}</DataHeader>
            <DataHeader>{C.failed}</DataHeader>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {projects.map((p) => (
            <ProjectRow key={p.project} figures={p} />
          ))}
          {projects.length === 0 && (
            <Table.Row bg="transparent">
              <DataCell colSpan={7} muted>
                {A.empty}
              </DataCell>
            </Table.Row>
          )}
        </Table.Body>
      </DataTable>
      <Footnote>{A.footnote}</Footnote>
    </Card>
  );
}

/** A retention from its text: a whole number of days the schema accepts. */
function parseRetention(text: string): number | undefined {
  const days = parseWhole(text);
  return days !== undefined && days <= MAX_RETENTION_DAYS ? days : undefined;
}

/** How long visits are kept, edited in the settings draft. */
function RecordingCard({ document, edit }: { document: SettingsDocument; edit: (update: (d: SettingsDocument) => void) => void }) {
  const R = A.recording;

  return (
    <Section title={R.title} description={R.description}>
      <Box w="200px">
        <DraftField
          label={R.keep}
          unit={R.unit}
          help="activity.retention_days"
          value={document.activity?.retention_days ?? DEFAULT_RETENTION_DAYS}
          format={String}
          parse={parseRetention}
          invalid={R.invalid}
          onCommit={(v) => edit((d) => (d.activity = { ...d.activity, retention_days: v }))}
        />
      </Box>
    </Section>
  );
}

/** The activity page. */
export function Activity() {
  const [days, setDays] = useState<Period>(30);
  const [project, setProject] = useState<string | null>(null);
  const timeZone = useMemo(browserTimeZone, []);
  const report = useActivity(days, timeZone, project);
  const { document, active, edit } = useDraft();

  const projects = Object.keys(active.data?.document.projects ?? {}).sort();
  const recordingOff = active.data?.document.activity?.retention_days === 0;

  return (
    <>
      <PageHeader
        title={A.title}
        description={A.description}
        action={<Filters days={days} onDays={setDays} project={project} onProject={setProject} projects={projects} />}
      />

      <Stack px="8" gap="6">
        {recordingOff && <Callout title={A.off.title}>{A.off.body}</Callout>}
        {report.isError && !report.data && <Problem title={strings.common.loadFailed} detail={report.error.message} />}

        {report.data && (
          <>
            <Text color="fg.muted">{activitySummary(report.data)}</Text>
            <VisitsChart days={report.data.days} />
            <OutcomesCard outcomes={report.data.outcomes} />
            <ProjectsTable projects={report.data.projects} />
          </>
        )}

        {document && <RecordingCard document={document} edit={edit} />}
      </Stack>
    </>
  );
}
