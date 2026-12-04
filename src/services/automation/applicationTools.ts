import { applicationConnections } from './applicationConnections';
import { applicationData } from './applicationData';
import { applicationDiagnostics } from './applicationDiagnostics';
import { applicationDocuments } from './applicationDocuments';
import { applicationPlot } from './applicationPlot';
import { spatialPlotTool } from './applicationSpatial';
import { applicationWorkspace } from './applicationWorkspace';
import type { AutomationTool } from './types';

export const applicationTools: AutomationTool[] = [
  ...applicationConnections,
  ...applicationData,
  ...applicationDiagnostics,
  ...applicationDocuments,
  ...applicationPlot,
  ...applicationWorkspace,
  spatialPlotTool,
];
