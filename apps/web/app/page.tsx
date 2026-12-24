import {
  Audience,
  CliShowcase,
  Comparison,
  FeatureBento,
  Footer,
  GeneratorShowcase,
  GetStarted,
  Hero,
  HonestLimits,
  Nav,
  PersonalityLab,
  Playground,
  ReadingShowcase,
  RecorderShowcase,
  ScrollShowcase,
  TrustStrip,
  TypingShowcase,
} from '../components/sections';
import { CLI_PUBLISHED } from '../lib/cli';

export default function Page() {
  return (
    <>
      <Nav showCli={CLI_PUBLISHED} />
      <main>
        <Hero showCli={CLI_PUBLISHED} />
        <Comparison />
        <Playground />
        {CLI_PUBLISHED && <CliShowcase />}
        <TypingShowcase />
        <ReadingShowcase />
        <ScrollShowcase />
        <RecorderShowcase />
        <GeneratorShowcase />
        <Audience />
        <FeatureBento />
        <PersonalityLab />
        <GetStarted showCli={CLI_PUBLISHED} />
        <TrustStrip />
        <HonestLimits />
      </main>
      <Footer />
    </>
  );
}
