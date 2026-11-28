/**
 * Entry point for refining: judgements a pattern cannot make, and what a model is worth at them.
 *
 * Optional, and kept off every path that does not ask for it — nothing in `hook/` or `scanning/`
 * imports this area, so a repository that uses no refinement pays nothing for its existence.
 *
 * The surface is the pieces of a calibration run, so a library user can measure a model their own
 * way (a different judge, a different report) without re-implementing the scoring. Formatting and
 * naming details stay internal.
 */
export type { CalibrationRequest } from './calibrate.ts'
export { CalibrationError, runCalibration } from './calibrate.ts'
export type { Catalogued } from './catalogue.ts'
export { loadRefinements } from './catalogue.ts'
export type { Example, ExampleSet } from './examples.ts'
export { parseExamples } from './examples.ts'
export type { Judge, SystemOneResponse, Verdict } from './judge.ts'
export { JudgeError, systemOneJudge } from './judge.ts'
export type { Judged, Metrics, Scores } from './measure.ts'
export { judgeAll, summarise } from './measure.ts'
export type { Machine, Measurement } from './measurement.ts'
export { MeasurementError, parseMeasurement, renderMeasurement, writeMeasurement } from './measurement.ts'
export type { Question, Refinement } from './refinement.ts'
export { parseRefinement, RefinementError } from './refinement.ts'
