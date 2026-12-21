import React from 'react';
import {useTranslation} from 'react-i18next';
import ButtonSm from '@/components/ui-components/ButtonSm';
import {useTutorial} from './TutorialContext';

// The tour's navigation row: step label + Back / Deeper / Next, plus a quiet Skip.
// Rendered directly inside the pointer bubble (and the fallback card), so the
// controls sit right where the user is reading. "Deeper" only appears on steps
// that declare a sub-tour; it's a detour that rejoins the main path.
export const TourNav: React.FC = () => {
    const {t} = useTranslation();
    const {currentStep, stepLabel, canGoBack, canGoDeeper, next, back, deeper, skip} = useTutorial();
    const docsUrl = currentStep?.docsUrl;
    const docsLabelKey = currentStep?.docsLabelKey ?? 'tour.controls.docs';

    return (
        <div className="tour-nav flex flex-col gap-2">
            {docsUrl && (
                <ButtonSm
                    iconClass="learn-icon"
                    text={t(docsLabelKey)}
                    rightSideIcon="externallink"
                    textColor="text-gray"
                    className="tour-docs-link"
                    onClick={() => window.open(docsUrl, '_blank')}
                />
            )}
            <div className="justify-content-space-between flex flex-row items-center gap-1">
                <ButtonSm
                    text={t('tour.controls.skip')}
                    buttonType="tertiary"
                    textColor="text-gray"
                    className="tour-skip-link"
                    onClick={skip}
                />
                <span className="tour-step-counter text sm text-gray">{stepLabel}</span>
                <div className="tour-nav-buttons flex flex-row items-center gap-1">
                    <ButtonSm
                        text={t('tour.controls.back')}
                        buttonType="quaternary"
                        className="flex-1 justify-center"
                        onClick={back}
                        disabled={!canGoBack}
                    />
                    {canGoDeeper && (
                        <ButtonSm
                            text={t('tour.controls.deeper')}
                            buttonType="secondary"
                            textColor="text-white"
                            className="flex-1 justify-center"
                            onClick={deeper}
                        />
                    )}
                    <ButtonSm
                        text={t('tour.controls.next')}
                        textColor="text-white"
                        className="primary accent flex-1 justify-center"
                        onClick={next}
                    />
                </div>
            </div>
        </div>
    );
};
