import { useLocalSearchParams } from 'expo-router';

import { FeatureDetail } from '@/features/feature/feature-detail';

export default function FeatureScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <FeatureDetail id={id} />;
}
