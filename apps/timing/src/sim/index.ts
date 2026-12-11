/** The local stand-in for core's MIDI ports, clocks, scheduler and simulated devices (Core spec §3), in one place. */
export type { MidiMessage, MidiMessageListener, MidiPortInfo, MidiInputPort, MidiOutputPort, MidiPort, TimerClock } from './types';
export { performanceClock, VirtualClock, AcceleratedClock } from './clock';
export { seededRandom, sampler, type Random, type Distribution } from './random';
export { SimulatedInput, SimulatedOutput, simulatedId } from './port';
export { createClockSource, SimulatedClockSource, type ClockSourceOptions } from './clocksource';
export { createLoopback, DIN_BYTE_MS, type Loopback, type LoopbackOptions } from './loopback';
export { createFollower, type Follower, type FollowerOptions } from './follower';
export { createDriftPair, type DriftPair, type DriftPairOptions, type DriftMode } from './driftpair';
export { coarseInput } from './coarse';
export { Scheduler, type MidiClockHandle, type SchedulerOptions } from './scheduler';
export { createSimulatedRig, isSimulated, SIMULATED_PORT_NAMES, type SimulatedRig, type SimulatedRigOptions } from './rig';
export { requestPorts, type MidiStatus, type WebMidiPorts } from './webmidi';
