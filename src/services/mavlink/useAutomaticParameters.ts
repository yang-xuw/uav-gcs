import { useEffect } from 'react';
import { startAutomaticParameterReads } from './parameters/requests';

export function useAutomaticParameters() {
  useEffect(startAutomaticParameterReads, []);
}
