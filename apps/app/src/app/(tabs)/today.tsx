import { PlaceholderScreen } from '@/features/shell/placeholder-screen';

export default function TodayScreen() {
  const date = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  return (
    <PlaceholderScreen
      title="Today"
      subtitle={date}
      body="Your day will be drawn here as a route: discovery, testing, steering and waiting, with a control at every switch."
    />
  );
}
