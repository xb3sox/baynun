import { getTranslation } from "~/lib/i18n";

import { Container, SectionTitle } from "./primitives";
import { VideoPlayer } from "./video-player";

export const ProductVideo = async () => {
  const { t } = await getTranslation({ ns: "marketing" });

  return (
    <section aria-labelledby="video-title" className="pt-20 sm:pt-28">
      <Container className="flex flex-col items-center gap-5 text-center">
        <SectionTitle id="video-title" text={t("landing.video.title")} />
        <p
          id="video-description"
          className="text-muted-foreground max-w-2xl text-pretty sm:text-lg"
        >
          {t("landing.video.body")}
        </p>
        <VideoPlayer
          playLabel={t("landing.video.play")}
          pauseLabel={t("landing.video.pause")}
        />
      </Container>
    </section>
  );
};
