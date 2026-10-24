import type { ChannelSampleMap } from '../../../data/ChannelSampleBuffer';
import type { PlotChartConfig, PlotMessageOption } from '../../../models/plot';

function makeId() {
  return `pc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

export function defaultConfig(paused = false, id = makeId()): PlotChartConfig {
  return {
    id,
    selectedMessageName: '',
    selectedChannelKeys: [],
    xAxisChannelKey: '',
    height: 240,
    paused,
    dragMode: 'pan',
    yMode: 'auto',
    fixedYRange: null,
    decimalPlaces: 3,
    hiddenChannelKeys: [],
    viewState: {
      x: null,
      y: null,
      xManuallyAdjusted: false,
    },
  };
}

interface ResolvedPresetField {
  channelKey: string;
  messageName: string;
}

function messageCandidates(
  messageOptions: PlotMessageOption[],
  baseNames: string[],
): PlotMessageOption[] {
  const matches: PlotMessageOption[] = [];
  for (const baseName of baseNames) {
    const exact = messageOptions.find((message) => message.messageName === baseName);
    if (exact) matches.push(exact);
    matches.push(
      ...messageOptions
        .filter((message) => message.messageName.startsWith(`${baseName}#`))
        .sort((a, b) => a.messageName.localeCompare(b.messageName)),
    );
  }
  return matches;
}

function resolvePresetField(
  messageOptions: PlotMessageOption[],
  sampleMap: ChannelSampleMap,
  baseNames: string[],
  fieldNames: string[],
): ResolvedPresetField | null {
  for (const message of messageCandidates(messageOptions, baseNames)) {
    for (const fieldName of fieldNames) {
      const field = message.fields.find((candidate) => candidate.fieldKey === fieldName);
      if (
        field
        && (sampleMap[field.channelKey] ?? []).some((sample) => Number.isFinite(sample.value))
      ) {
        return {
          channelKey: field.channelKey,
          messageName: message.messageName,
        };
      }
    }
  }
  return null;
}

function collectPresetFields(
  messageOptions: PlotMessageOption[],
  sampleMap: ChannelSampleMap,
  baseNames: string[],
  fieldPattern: RegExp,
): ResolvedPresetField[] {
  const fields: ResolvedPresetField[] = [];
  for (const message of messageCandidates(messageOptions, baseNames)) {
    for (const field of message.fields) {
      if (
        fieldPattern.test(field.fieldKey)
        && (sampleMap[field.channelKey] ?? []).some((sample) => Number.isFinite(sample.value))
      ) {
        fields.push({
          channelKey: field.channelKey,
          messageName: message.messageName,
        });
      }
      fieldPattern.lastIndex = 0;
    }
  }
  return fields;
}

function numericFieldSuffix(field: ResolvedPresetField): number {
  const match = /\.(\d+)$/.exec(field.channelKey);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function presetChart(
  title: string,
  fields: Array<{ field: ResolvedPresetField | null; label: string; }>,
  xAxis: ResolvedPresetField | null = null,
): PlotChartConfig | null {
  const available = fields.filter(
    (item): item is { field: ResolvedPresetField; label: string; } => item.field !== null,
  );
  if (available.length === 0) return null;

  const chart = defaultConfig(true);
  chart.title = title;
  chart.selectedMessageName = available[0].field.messageName;
  chart.selectedChannelKeys = available.map((item) => item.field.channelKey);
  chart.seriesLabels = Object.fromEntries(
    available.map((item) => [item.field.channelKey, item.label]),
  );
  chart.xAxisChannelKey = xAxis?.channelKey ?? '';
  return chart;
}

export function buildUlgFlightOverview(
  messageOptions: PlotMessageOption[],
  sampleMap: ChannelSampleMap,
): PlotChartConfig[] {
  const find = (messages: string[], fields: string[]) =>
    resolvePresetField(messageOptions, sampleMap, messages, fields);
  const charts: Array<PlotChartConfig | null> = [];

  const positionX = find(['vehicle_local_position'], ['x']);
  const positionY = find(['vehicle_local_position'], ['y']);
  charts.push(
    presetChart(
      'XY Flight Path',
      [{ field: positionY, label: 'Y' }],
      positionX,
    ),
  );

  charts.push(
    presetChart('Altitude', [
      {
        field: find(['vehicle_local_position'], ['altitude_m']),
        label: 'Actual',
      },
      {
        field: find(['vehicle_local_position_setpoint'], ['altitude_setpoint_m']),
        label: 'Setpoint',
      },
    ]),
  );

  charts.push(
    presetChart('Velocity', [
      { field: find(['vehicle_local_position'], ['vx']), label: 'Actual VX' },
      { field: find(['vehicle_local_position'], ['vy']), label: 'Actual VY' },
      { field: find(['vehicle_local_position'], ['vz']), label: 'Actual VZ' },
      {
        field: find(['vehicle_local_position_setpoint'], ['vx']),
        label: 'Setpoint VX',
      },
      {
        field: find(['vehicle_local_position_setpoint'], ['vy']),
        label: 'Setpoint VY',
      },
      {
        field: find(['vehicle_local_position_setpoint'], ['vz']),
        label: 'Setpoint VZ',
      },
    ]),
  );

  charts.push(
    presetChart('Roll / Pitch / Yaw', [
      { field: find(['vehicle_attitude'], ['roll_deg']), label: 'Roll' },
      { field: find(['vehicle_attitude'], ['pitch_deg']), label: 'Pitch' },
      { field: find(['vehicle_attitude'], ['yaw_deg']), label: 'Yaw' },
      {
        field: find(['vehicle_attitude_setpoint'], ['roll_setpoint_deg']),
        label: 'Roll SP',
      },
      {
        field: find(['vehicle_attitude_setpoint'], ['pitch_setpoint_deg']),
        label: 'Pitch SP',
      },
      {
        field: find(['vehicle_attitude_setpoint'], ['yaw_setpoint_deg']),
        label: 'Yaw SP',
      },
    ]),
  );

  charts.push(
    presetChart('Angular Rate', [
      {
        field: find(['vehicle_angular_velocity'], ['roll_rate_deg_s']),
        label: 'Roll',
      },
      {
        field: find(['vehicle_angular_velocity'], ['pitch_rate_deg_s']),
        label: 'Pitch',
      },
      {
        field: find(['vehicle_angular_velocity'], ['yaw_rate_deg_s']),
        label: 'Yaw',
      },
      {
        field: find(['vehicle_rates_setpoint'], ['roll_rate_setpoint_deg_s']),
        label: 'Roll SP',
      },
      {
        field: find(['vehicle_rates_setpoint'], ['pitch_rate_setpoint_deg_s']),
        label: 'Pitch SP',
      },
      {
        field: find(['vehicle_rates_setpoint'], ['yaw_rate_setpoint_deg_s']),
        label: 'Yaw SP',
      },
    ]),
  );

  const motorFields = collectPresetFields(
    messageOptions,
    sampleMap,
    ['actuator_motors'],
    /^control\.\d+$/,
  ).sort((a, b) => numericFieldSuffix(a) - numericFieldSuffix(b));
  const legacyMotorFields = motorFields.length > 0
    ? []
    : collectPresetFields(
      messageOptions,
      sampleMap,
      ['actuator_outputs'],
      /^output\.\d+$/,
    ).sort((a, b) => numericFieldSuffix(a) - numericFieldSuffix(b));
  charts.push(
    presetChart(
      'Motor Outputs',
      [...motorFields, ...legacyMotorFields].map((field, index) => ({
        field,
        label: `Motor ${index + 1}`,
      })),
    ),
  );

  const servoFields = collectPresetFields(
    messageOptions,
    sampleMap,
    ['actuator_servos'],
    /^control\.\d+$/,
  ).sort((a, b) => numericFieldSuffix(a) - numericFieldSuffix(b));
  const legacyServoFields = servoFields.length > 0
    ? []
    : collectPresetFields(
      messageOptions,
      sampleMap,
      ['actuator_outputs#1'],
      /^output\.\d+$/,
    ).sort((a, b) => numericFieldSuffix(a) - numericFieldSuffix(b));
  charts.push(
    presetChart(
      'Servo Outputs',
      [...servoFields, ...legacyServoFields].map((field, index) => ({
        field,
        label: `Servo ${index + 1}`,
      })),
    ),
  );

  const manualMessage = messageCandidates(messageOptions, ['manual_control_setpoint'])[0];
  if (manualMessage) {
    const modernManualFields = [
      { key: 'y', label: 'Roll' },
      { key: 'x', label: 'Pitch' },
      { key: 'r', label: 'Yaw' },
      { key: 'z', label: 'Throttle' },
    ];
    const legacyManualFields = [
      { key: 'roll', label: 'Roll' },
      { key: 'pitch', label: 'Pitch' },
      { key: 'yaw', label: 'Yaw' },
      { key: 'throttle', label: 'Throttle' },
    ];
    const hasModernFields = modernManualFields.some(({ key }) =>
      manualMessage.fields.some((field) => field.fieldKey === key));
    const primaryFields = hasModernFields ? modernManualFields : legacyManualFields;
    const manualFields = primaryFields
      .map(({ key, label }) => ({
        field: find(['manual_control_setpoint'], [key]),
        label,
      }));
    const auxFields = manualMessage.fields
      .filter((field) => /^aux\d+$/i.test(field.fieldKey))
      .sort((a, b) => a.fieldKey.localeCompare(b.fieldKey, undefined, { numeric: true }))
      .map((field) => ({
        field: find(['manual_control_setpoint'], [field.fieldKey]),
        label: field.fieldKey.toUpperCase(),
      }));
    charts.push(presetChart('Manual Control Setpoint', [...manualFields, ...auxFields]));
  }

  charts.push(
    presetChart('Battery Voltage', [
      { field: find(['battery_status'], ['voltage_v']), label: 'Voltage' },
    ]),
  );

  charts.push(
    presetChart('GPS Accuracy', [
      { field: find(['vehicle_gps_position'], ['eph']), label: 'Horizontal' },
      { field: find(['vehicle_gps_position'], ['epv']), label: 'Vertical' },
    ]),
  );

  const vibrationFields = collectPresetFields(
    messageOptions,
    sampleMap,
    ['vehicle_imu_status'],
    /^accel_vibration_metric$/,
  );
  charts.push(
    presetChart(
      'Vibration',
      vibrationFields.map((field, index) => ({
        field,
        label: `IMU ${index}`,
      })),
    ),
  );

  return charts.filter((chart): chart is PlotChartConfig => chart !== null);
}
