import React from 'react';

interface RearrangeVideosButtonsProps {onRearrange: () => void; onReset: () => void}

export const RearrangeVideosButtons: React.FC<RearrangeVideosButtonsProps> = ({onRearrange, onReset}) => (
    <div className="flex flex-row gap-1 w-full">
        <button type="button" className="button sm secondary br-1 flex-1" onClick={onRearrange}
            title="Show the videos in another arrangement">
            <p className="text md text-white">Rearrange videos</p>
        </button>
        <button type="button" className="button sm secondary br-1" onClick={onReset}
            title="Go back to the automatic arrangement and undo videos you moved or resized">
            <p className="text md text-white">Reset</p>
        </button>
    </div>
);
