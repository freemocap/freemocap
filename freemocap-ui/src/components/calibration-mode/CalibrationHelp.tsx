import charucoBoardImage from '@/assets/images/charuco_board.webp';
import AnchoredInfo from '@/components/ui-components/AnchoredInfo';
import {EXTERNAL_URLS} from '@/constants/external-urls';

export function CalibrationHelp() {
    return <AnchoredInfo title="How to calibrate"
        text="Print a ChArUco board and enter its measured square size. Show it to every camera while recording; move and rotate it through the capture volume."
        imageSrc={charucoBoardImage} link={{label: 'Download ChArUco board', url: EXTERNAL_URLS.CALIBRATION_GUIDE}}/>;
}
