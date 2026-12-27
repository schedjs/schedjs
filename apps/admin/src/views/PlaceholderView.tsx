import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../../packages/registry/items/card/react/card.js';

/** Stand-in view for screens whose content lands in follow-up tasks (5852–5855, 5629). */
export function PlaceholderView({ title, description }: { title: string; description: string }) {
  return (
    <Card id={title.toLowerCase().replace(/\s+/g, '-')} aria-labelledby="placeholder-heading">
      <CardHeader>
        <CardTitle id="placeholder-heading">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground">Экран в разработке — заведён маршрутом History API (decision:125).</p>
      </CardContent>
    </Card>
  );
}
