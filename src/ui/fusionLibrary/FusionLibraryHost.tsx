import React from 'react';
import { FusionLibraryPage } from '../FusionLibraryPage';
import { FusionLibraryV2 } from './FusionLibraryV2';
import { useFusionLibraryVersionStore } from './versionPref';

export const FusionLibraryHost: React.FC = () => {
  const version = useFusionLibraryVersionStore((s) => s.version);
  return version === 'v2' ? <FusionLibraryV2 /> : <FusionLibraryPage />;
};
